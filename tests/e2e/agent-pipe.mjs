// Test only: offers a Linux ssh-agent (reached over TCP) as a Windows named pipe, where RickSSH looks for agents.
// Usage: node agent-pipe.mjs <pipeName> <tcpPort>
import net from 'node:net';
const [,, name, port] = process.argv;
net.createServer((c) => { const s = net.connect(Number(port), '127.0.0.1'); c.pipe(s).pipe(c); for (const x of [c, s]) x.on('error', () => (c.destroy(), s.destroy())); }).listen(`\\\\.\\pipe\\${name}`, () => console.log('ready'));
