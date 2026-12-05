const express = require('express');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const pino = require('pino');

const app = express();
app.use(express.json({ limit: '2kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const active = new Set();
const MAX_ACTIVE = 5;

app.post('/pair', async (req, res) => {
  const number = String(req.body?.number || '').replace(/\D/g, '');
  if (!/^[1-9]\d{7,14}$/.test(number)) return res.status(400).json({ error: 'Enter your number with country code, e.g. 2547XXXXXXXX' });
  if (active.has(number) || active.size >= MAX_ACTIVE) return res.status(429).json({ error: 'Busy. Try again in a few minutes.' });
  active.add(number);

  let dir, sock, timer, done = false;
  const cleanup = async () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    try { sock?.end(undefined); } catch {}
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    active.delete(number);
  };
  const fail = async (msg) => {
    if (!res.headersSent) res.status(500).json({ error: msg });
    await cleanup();
  };

  try {
    const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, Browsers, DisconnectReason, delay } = await import('@whiskeysockets/baileys');
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pair-'));
    const { version } = await fetchLatestBaileysVersion();
    timer = setTimeout(() => fail('Timed out. Try again.'), 180000);

    const start = async () => {
      const { state, saveCreds } = await useMultiFileAuthState(dir);
      let writes = Promise.resolve();
      let asked = false;
      sock = makeWASocket({ version, auth: state, logger: pino({ level: 'silent' }), browser: Browsers.ubuntu('Chrome') });
      sock.ev.on('creds.update', () => { writes = writes.then(saveCreds); });
      sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
        try {
          if (done) return;
          if (qr && !asked && !state.creds.registered) {
            asked = true;
            const code = await sock.requestPairingCode(number);
            if (!res.headersSent) res.json({ code: code.match(/.{1,4}/g).join('-') });
          }
          if (connection === 'open') {
            await delay(5000);
            await writes;
            await saveCreds();
            const creds = await fs.readFile(path.join(dir, 'creds.json'));
            const archive = { format: 'keith-multifile-auth-v1', files: { 'creds.json': creds.toString('base64') } };
            const session = 'YOBIH;;;' + zlib.gzipSync(JSON.stringify(archive)).toString('base64');
            const me = sock.user.id.split(':')[0] + '@s.whatsapp.net';
            await sock.sendMessage(me, { text: session });
            await sock.sendMessage(me, { text: '⚡ YOBIH BUG BOT ⚡\nThe message above is your SESSION. Never share it.\n\nPOWERED BY DEV YOBIH' });
            await delay(3000);
            await cleanup();
          } else if (connection === 'close') {
            const status = lastDisconnect?.error?.output?.statusCode;
            if (status === DisconnectReason.restartRequired) { await writes; await start(); }
            else await fail('Connection closed. Try again.');
          }
        } catch (e) {
          console.error('Pairing error:', e.message);
          await fail('Pairing failed. Try again.');
        }
      });
    };
    await start();
  } catch (e) {
    console.error('Pairing error:', e.message);
    await fail('Pairing failed. Try again.');
  }
});

app.listen(process.env.PORT || 3000, () => console.log('YOBIH BUG BOT pair site running'));
