// A terminal view of an existing Rex block, over an authenticated Unix socket.
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { once } from 'node:events';
import { createConnection } from 'node:net';

const { values } = parseArgs({ options: {
    socket: { type: 'string' }, session: { type: 'string' }, block: { type: 'string' }
} });
const { default: WebSocket } = await import('ws').catch(() => {
    console.error('Missing ws. Run npm ci --omit=dev --ignore-scripts in the rex-local integration directory.');
    process.exit(1);
});
const { stdin, stdout } = process;
const ESC = '\x1b';
const CSI = ESC + '[';
const chunkLimit = 512 * 1024;
let socket, changes, active = false, stopped = false;
let nextId = 0;
const pending = new Map();

function finish(error) {
    if (stopped) return;
    stopped = true;
    if (active) {
        stdin.pause();
        stdin.setRawMode(false);
        stdout.write(CSI + '?1l' + CSI + '?2004l' + CSI + '?7h' + CSI + '0m' +
            CSI + '?25h' + CSI + '?1049l');
    }
    if (error) {
        // Server errors should never be interpreted by the outer terminal.
        process.stderr.write(cleanScreen(String(error.message || error)).text + '\n');
        process.exitCode = 1;
    }
    for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(error || new Error('Console closed'));
    }
    pending.clear();
    changes?.terminate();
    socket?.terminate();
}

function request(method, payload = {}) {
    const id = String(++nextId);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error('Rex timed out: ' + method));
        }, 12000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({type: 'request', id, method, payload}), error => {
            if (error) finish(error);
        });
    });
}

function openSocket(path, protocol) {
    return new WebSocket('ws://localhost' + path, protocol, {
        createConnection: () => createConnection({path: values.socket}),
        handshakeTimeout: 12000, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false
    });
}

async function connect() {
    socket = openSocket('/api/control', 'rex.control.v1');
    await once(socket, 'open');
    const hello = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Rex handshake timed out')), 10000);
        const abort = () => { clearTimeout(timer); reject(new Error('Rex connection closed')); };
        socket.once('close', abort);
        socket.once('message', data => {
            clearTimeout(timer);
            socket.off('close', abort);
            try {
                const reply = JSON.parse(data);
                if (reply.type !== 'welcome') throw new Error('Rex rejected the handshake');
                resolve();
            } catch (error) { reject(error); }
        });
    });
    socket.on('error', error => finish(error));
    socket.on('close', () => finish(new Error('Rex connection closed')));
    socket.send(JSON.stringify({type: 'hello', api_revision: 11, api_min_revision: 10,
        client: {kind: 'cli', name: 'herdr-pane', platform: process.platform, version: '1'}}));
    await hello;
    socket.on('message', data => {
        try {
            const reply = JSON.parse(data);
            if (reply.type !== 'response') return;
            const entry = pending.get(reply.id);
            if (!entry) return;
            clearTimeout(entry.timer);
            pending.delete(reply.id);
            if (reply.error) entry.reject(new Error(reply.error.message || JSON.stringify(reply.error)));
            else entry.resolve(reply.payload);
        } catch (error) { finish(error); }
    });
}

async function resolveTarget(kind, name, session) {
    const query = { kinds: [kind], queries: [name] };
    if (session) query.scope = {session};
    const { results } = await request('target.resolve', query);
    const match = results?.[0];
    if (match?.status !== 'resolved' || match.target?.kind !== kind ||
        match.target[kind + '_id'] !== name || (session && match.target.session_id !== session)) {
        throw new Error(`Rex ${kind} "${name}": ${match?.status || 'not found'}`);
    }
    return match.target;
}

// Only screen text, SGR colors and horizontal cell offsets may reach this pane.
// In particular OSC 52, title changes, clipboard, hyperlinks, APC and DCS
// records are consumed as complete strings rather than replayed on this Mac.
function cleanScreen(source, styles = false) {
    let cursor;
    const controls = /\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c|$)|\x1b[ -/]*[@-~]|[\x00-\x09\x0b-\x1f\x7f-\x9f]/g;
    const text = source.replace(controls, token => {
        if (styles && /^\x1b\[[0-9;:]*m$/.test(token)) return token;
        if (styles && /^\x1b\[[0-9]*C$/.test(token)) return token;
        const position = /^\x1b\[(\d+);(\d+)H$/.exec(token);
        if (position) cursor = {row: Number(position[1]), col: Number(position[2])};
        return '';
    });
    return {text, cursor};
}

async function main() {
    if (!values.socket?.startsWith('/') || !values.session || !values.block) {
        throw new Error('Usage: --socket PATH --session SESSION --block BLOCK');
    }
    if (!stdin.isTTY || !stdout.isTTY) {
        throw new Error('Rex pane attachment requires an interactive terminal.');
    }
    await connect();
    const sessionTarget = await resolveTarget('session', values.session);
    const session = sessionTarget.session_id;
    const blockTarget = await resolveTarget('block', values.block, session);
    const block = blockTarget.block_id;
    const heading = cleanScreen((sessionTarget.label || session) + ' / ' + (blockTarget.label || block))
        .text.replace(/[\n\u202a-\u202e\u2066-\u2069]/g, ' ');
    await request('session.attach', {session_id: session});
    const terminal = (method, args = {}) => request('com.superlogical.terminal.' + method,
        {session_id: session, block_id: block, args});

    let screenBytes = 0;
    async function readScreen(viewportRows) {
        const result = await terminal('format', {format: 'vt', extra_cursor: true, max_bytes: 32768});
        let chunks = [result.content];
        let offset = Buffer.byteLength(result.content);
        screenBytes = result.total || offset;
        if (result.id != null) {
            // Fetch only the visible tail of a large scrollback.
            const tailBudget = Math.max(128 * 1024, Math.min(2 * 1024 * 1024,
                (viewportRows || 1) * Math.max(80, stdout.columns || 80) * 16));
            const skip = result.total > offset + tailBudget;
            if (skip) {
                offset = result.total - tailBudget;
                chunks = [];
            }
            for (;;) {
                let part;
                try {
                    part = await terminal('blob_read', {id: result.id, offset, max_bytes: chunkLimit});
                } catch (error) {
                    // The suffix can start on a UTF-8 continuation byte.
                    if (!skip || chunks.length || offset >= result.total - tailBudget + 3 ||
                        !/utf-?8|character boundar/i.test(error.message)) throw error;
                    offset++;
                    continue;
                }
                chunks.push(part.data);
                offset += Buffer.byteLength(part.data);
                screenBytes = part.total || offset;
                if (part.eof) break;
                if (!part.data) throw new Error('Incomplete Rex screen');
            }
            if (skip) {
                const suffix = chunks.join('');
                const newline = suffix.indexOf('\n');
                chunks = [newline < 0 ? '' : suffix.slice(newline + 1)];
            }
        }
        return cleanScreen(chunks.join(''), true);
    }
    active = true;
    stdout.write(CSI + '?1049h' + CSI + '?7l' + CSI + '?25l');
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    // Keep input in order and never retry a write on an uncertain connection.
    let writing = Promise.resolve();
    stdin.on('data', data => {
        if (stopped) return;
        const detach = data.indexOf('\x1d');
        const input = detach < 0 ? data : data.slice(0, detach);
        if (input) writing = writing.then(async () => {
            for (const [part] of input.matchAll(/[\s\S]{1,8192}/gu)) {
                if (stopped) return;
                await terminal('write', {data: part});
            }
        }).catch(finish);
        if (detach >= 0) {
            stdin.pause();
            writing.then(() => finish());
        }
    });
    stdin.on('end', () => finish());
    stdin.resume();
    let generation = 0, streaming = false, seen = -1, nextRedraw = 0;
    stdout.on('resize', () => generation++);
    // The server's data channel notifies us of PTY updates. Its binary
    // Ghostty snapshot and untrusted escape sequences are never played back.
    // The control API renders each coalesced update from authoritative state.
    async function watchChanges() {
        const protocol = 'rex.data.terminal.v1';
        const {ticket} = await request('data.connect', {session_id: session, block_id: block,
            data_ref_id: 'terminal', subprotocol: protocol});
        if (stopped) return;
        changes = openSocket('/api/data', protocol);
        changes.on('error', () => { streaming = false; });
        changes.on('close', () => { streaming = false; });
        await once(changes, 'open');
        let hello = true;
        changes.on('message', bytes => {
            if (hello) {
                hello = false;
                streaming = bytes.length === 32 && bytes[0] === 0x81;
                if (!streaming) changes.terminate();
            }
            generation++;
        });
        changes.send(Buffer.concat([Buffer.from([1]), Buffer.from(ticket, 'base64url')]));
    }
    watchChanges().catch(() => { streaming = false; });
    let nextLayout = 0, rows = 24, showCursor = true, modeCodes = '', previousFrame = '';
    while (!stopped) {
        if (streaming && seen === generation && Date.now() < nextRedraw) {
            await sleep(100);
            continue;
        }
        seen = generation;
        if (Date.now() >= nextLayout) {
            const [size, settings] = await Promise.all([terminal('size'), terminal('modes')]);
            rows = Math.max(1, size.rows);
            const mode = n => settings.modes?.find(m => !m.ansi && m.number === n)?.set;
            showCursor = mode(25) !== false;
            modeCodes = CSI + '?2004' + (mode(2004) ? 'h' : 'l') + CSI + '?1' + (mode(1) ? 'h' : 'l');
            nextLayout = Date.now() + 1500;
        }
        const {text, cursor} = await readScreen(rows);
        if (stopped) break;
        const height = Math.max(1, stdout.rows - 1);
        const width = Math.max(1, stdout.columns);
        const screen = text.split('\n').slice(-rows);
        const top = Math.max(0, Math.min(screen.length - height, (cursor?.row || rows) - height));
        const shown = screen.slice(top, top + height);
        const parts = [modeCodes, CSI + '?25l', CSI + '0m', CSI + 'H', CSI + '2J',
            heading + '  ·  Ctrl+] 離開'];
        for (let i = 0; i < shown.length; i++) parts.push(CSI + (i + 2) + ';1H', shown[i]);
        if (showCursor && cursor && cursor.row > top && cursor.row <= top + height) {
            parts.push(CSI + (cursor.row - top + 1) + ';' + Math.min(width, cursor.col) + 'H', CSI + '?25h');
        }
        const frame = parts.join('');
        if (previousFrame !== frame) {
            if (!stdout.write(frame)) await once(stdout, 'drain');
            previousFrame = frame;
        }
        nextRedraw = Date.now() + 5000;
        await sleep(screenBytes >= 8 * 1024 * 1024 ? 750 : 150);
    }
}

for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.once(signal, () => finish());
main().catch(finish);
