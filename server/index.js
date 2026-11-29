import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import { Server } from 'socket.io';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.json({ limit: '1mb' }));

const DATABASE_URL = process.env.DATABASE_URL;
const SECRET = process.env.JWT_SECRET;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const LEGACY_DB_PATH = process.env.DB_PATH || path.join(root, 'data.json');

if (!DATABASE_URL) {
  console.error('DATABASE_URL is missing. Add the PostgreSQL Internal Database URL in Render Environment.');
  process.exit(1);
}
if (!SECRET) {
  console.error('JWT_SECRET is missing. Add a private random secret of at least 32 characters in Render Environment.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

function publicUser(u) {
  return { id: u.id, username: u.username, email: u.email };
}

function makeToken(user) {
  return jwt.sign({ id: user.id }, SECRET, { expiresIn: '7d' });
}

function auth(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/, '');
    req.user = jwt.verify(token, SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Please log in again.' });
  }
}

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username VARCHAR(30) NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      created_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      from_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      to_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message_text TEXT NOT NULL,
      created_at BIGINT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS messages_pair_time_idx
      ON messages (from_user, to_user, created_at);

    CREATE TABLE IF NOT EXISTS movies (
      id TEXT PRIMARY KEY,
      title VARCHAR(180) NOT NULL,
      url TEXT NOT NULL UNIQUE,
      added_by VARCHAR(100) NOT NULL,
      created_at BIGINT NOT NULL,
      thumbnail TEXT,
      source_title VARCHAR(100)
    );

    CREATE INDEX IF NOT EXISTS movies_created_at_idx
      ON movies (created_at DESC);
  `);

  // Import old JSON data once, if a legacy data.json file is present.
  // This keeps existing accounts/messages/movie links where that file is available.
  if (fs.existsSync(LEGACY_DB_PATH)) {
    try {
      const legacy = JSON.parse(fs.readFileSync(LEGACY_DB_PATH, 'utf8'));
      for (const u of legacy.users || []) {
        if (u?.id && u?.username && u?.email && u?.password) {
          await pool.query(
            `INSERT INTO users (id, username, email, password, created_at)
             VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
            [u.id, String(u.username).slice(0, 30), String(u.email).toLowerCase(), u.password, Number(u.createdAt) || Date.now()]
          );
        }
      }
      for (const m of legacy.messages || []) {
        if (m?.id && m?.from && m?.to && m?.text) {
          await pool.query(
            `INSERT INTO messages (id, from_user, to_user, message_text, created_at)
             VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
            [m.id, m.from, m.to, String(m.text).slice(0, 4000), Number(m.createdAt) || Date.now()]
          );
        }
      }
      for (const m of legacy.movies || []) {
        if (m?.id && m?.url) {
          await pool.query(
            `INSERT INTO movies (id, title, url, added_by, created_at, thumbnail, source_title)
             VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
            [m.id, String(m.title || 'Shared movie link').slice(0, 180), m.url, String(m.addedBy || 'Telegram'), Number(m.createdAt) || Date.now(), m.thumbnail || null, m.sourceTitle || null]
          );
        }
      }
      console.log('Legacy JSON import checked.');
    } catch (err) {
      console.warn('Legacy JSON import skipped:', err.message);
    }
  }
}

async function getLinkMetadata(url) {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) return {};
    const host = parsed.hostname.toLowerCase();
    const isYouTube = host === 'youtube.com' || host.endsWith('.youtube.com') ||
      host === 'youtu.be' || host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com');
    if (!isYouTube) return {};
    const endpoint = 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(parsed.href);
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return {};
    const data = await response.json();
    return {
      title: typeof data.title === 'string' ? data.title.slice(0, 180) : undefined,
      thumbnail: typeof data.thumbnail_url === 'string' ? data.thumbnail_url : undefined,
      sourceTitle: typeof data.author_name === 'string' ? data.author_name.slice(0, 100) : undefined
    };
  } catch (err) {
    console.warn('Could not fetch link preview:', err.message);
    return {};
  }
}

async function addMovie(title, url, addedBy = 'Telegram') {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  const normalizedUrl = parsed.href;
  const metadata = await getLinkMetadata(normalizedUrl);
  const movie = {
    id: randomUUID(),
    title: metadata.title || String(title || 'Shared movie link').slice(0, 180),
    url: normalizedUrl,
    addedBy,
    createdAt: Date.now(),
    thumbnail: metadata.thumbnail || null,
    sourceTitle: metadata.sourceTitle || null
  };
  const result = await pool.query(
    `INSERT INTO movies (id, title, url, added_by, created_at, thumbnail, source_title)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (url) DO NOTHING
     RETURNING id, title, url, added_by AS "addedBy", created_at AS "createdAt", thumbnail, source_title AS "sourceTitle"`,
    [movie.id, movie.title, movie.url, movie.addedBy, movie.createdAt, movie.thumbnail, movie.sourceTitle]
  );
  if (!result.rows[0]) return null;
  return { ...result.rows[0], createdAt: Number(result.rows[0].createdAt) };
}

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, database: 'connected' });
  } catch {
    res.status(503).json({ ok: false, database: 'unavailable' });
  }
});

app.post('/api/register', async (req, res) => {
  try {
    const { username, email, password } = req.body || {};
    if (!username || !email || !password || String(password).length < 8) {
      return res.status(400).json({ error: 'Enter a username, email and password of at least 8 characters.' });
    }
    const normalizedEmail = String(email).trim().toLowerCase();
    const exists = await pool.query('SELECT 1 FROM users WHERE email = $1', [normalizedEmail]);
    if (exists.rowCount) return res.status(409).json({ error: 'That email is already registered.' });
    const user = {
      id: randomUUID(),
      username: String(username).trim().slice(0, 30),
      email: normalizedEmail,
      password: await bcrypt.hash(String(password), 12),
      createdAt: Date.now()
    };
    await pool.query(
      'INSERT INTO users (id, username, email, password, created_at) VALUES ($1,$2,$3,$4,$5)',
      [user.id, user.username, user.email, user.password, user.createdAt]
    );
    res.json({ token: makeToken(user), user: publicUser(user) });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'That email is already registered.' });
    console.error('Registration error:', err.message);
    res.status(500).json({ error: 'Could not create your account. Please try again.' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const result = await pool.query('SELECT * FROM users WHERE email = $1', [String(email || '').trim().toLowerCase()]);
    const user = result.rows[0];
    if (!user || !await bcrypt.compare(String(password || ''), user.password)) {
      return res.status(401).json({ error: 'Incorrect email or password.' });
    }
    res.json({ token: makeToken(user), user: publicUser(user) });
  } catch (err) {
    console.error('Login error:', err.message);
    res.status(500).json({ error: 'Could not log in. Please try again.' });
  }
});

app.get('/api/me', auth, async (req, res) => {
  try {
    const result = await pool.query('SELECT id, username, email FROM users WHERE id = $1', [req.user.id]);
    if (!result.rows[0]) return res.status(401).json({ error: 'Account not found.' });
    res.json({ user: result.rows[0] });
  } catch {
    res.status(500).json({ error: 'Could not load account.' });
  }
});

app.get('/api/users', auth, async (_req, res) => {
  try {
    const result = await pool.query('SELECT id, username, email FROM users ORDER BY username');
    res.json({ users: result.rows });
  } catch {
    res.status(500).json({ error: 'Could not load users.' });
  }
});

app.get('/api/messages/:other', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, from_user AS "from", to_user AS "to", message_text AS text, created_at AS "createdAt"
       FROM messages
       WHERE (from_user = $1 AND to_user = $2) OR (to_user = $1 AND from_user = $2)
       ORDER BY created_at ASC`,
      [req.user.id, req.params.other]
    );
    res.json({ messages: result.rows.map(m => ({ ...m, createdAt: Number(m.createdAt) })) });
  } catch (err) {
    console.error('Message history error:', err.message);
    res.status(500).json({ error: 'Could not load messages.' });
  }
});

app.post('/api/messages', auth, async (req, res) => {
  try {
    const { to, text } = req.body || {};
    if (!to || !String(text || '').trim()) return res.status(400).json({ error: 'Choose a user and enter a message.' });
    const recipient = await pool.query('SELECT id FROM users WHERE id = $1', [to]);
    if (!recipient.rowCount) return res.status(400).json({ error: 'That user does not exist.' });
    const message = {
      id: randomUUID(),
      from: req.user.id,
      to,
      text: String(text).trim().slice(0, 4000),
      createdAt: Date.now()
    };
    await pool.query(
      'INSERT INTO messages (id, from_user, to_user, message_text, created_at) VALUES ($1,$2,$3,$4,$5)',
      [message.id, message.from, message.to, message.text, message.createdAt]
    );
    io.to(to).emit('message', message);
    res.json({ message });
  } catch (err) {
    console.error('Send message error:', err.message);
    res.status(500).json({ error: 'Could not send message.' });
  }
});

app.get('/api/movies', auth, async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, title, url, added_by AS "addedBy", created_at AS "createdAt", thumbnail, source_title AS "sourceTitle"
       FROM movies ORDER BY created_at DESC`
    );
    res.json({ movies: result.rows.map(m => ({ ...m, createdAt: Number(m.createdAt) })) });
  } catch (err) {
    console.error('Movies error:', err.message);
    res.status(500).json({ error: 'Could not load movie links.' });
  }
});

app.post('/api/movies', auth, async (req, res) => {
  try {
    const { title, url } = req.body || {};
    if (!url) return res.status(400).json({ error: 'Enter a valid HTTP or HTTPS link.' });
    const userResult = await pool.query('SELECT username FROM users WHERE id = $1', [req.user.id]);
    const movie = await addMovie(title || 'Shared movie link', url, userResult.rows[0]?.username || 'User');
    if (!movie) return res.status(400).json({ error: 'Enter a valid, new HTTP or HTTPS link.' });
    res.json({ movie });
  } catch (err) {
    console.error('Add movie error:', err.message);
    res.status(500).json({ error: 'Could not add this link.' });
  }
});

app.get('/api/telegram/status', auth, (_req, res) => {
  res.json({
    configured: Boolean(TELEGRAM_BOT_TOKEN),
    message: TELEGRAM_BOT_TOKEN ? 'Telegram bot collector is configured.' : 'Add TELEGRAM_BOT_TOKEN in your hosting environment.'
  });
});

// Bot polling collects links only from chats/channels where this bot can receive updates.
async function telegramPoll() {
  if (!TELEGRAM_BOT_TOKEN) {
    console.log('Telegram collector disabled: TELEGRAM_BOT_TOKEN is not set.');
    return;
  }
  let offset = 0;
  const endpoint = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;
  console.log('Telegram movie-link collector started.');
  while (true) {
    try {
      const response = await fetch(`${endpoint}/getUpdates?timeout=25&offset=${offset}&allowed_updates=%5B%22message%22%2C%22channel_post%22%5D`, {
        signal: AbortSignal.timeout(35000)
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.description || 'Telegram getUpdates failed');
      for (const update of data.result || []) {
        offset = update.update_id + 1;
        const msg = update.message || update.channel_post;
        const body = msg?.text || msg?.caption || '';
        const urls = body.match(/https?:\/\/[^\s<>]+/gi) || [];
        for (const raw of urls) {
          const url = raw.replace(/[),.!?]+$/, '');
          const title = body.replace(raw, '').trim().slice(0, 180) || 'Shared movie link';
          const movie = await addMovie(title, url, msg.chat?.title || msg.chat?.username || 'Telegram');
          if (movie) console.log('Saved Telegram link:', movie.title);
        }
      }
    } catch (err) {
      console.error('Telegram collector error:', err.message);
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

io.use((socket, next) => {
  try {
    const payload = jwt.verify(socket.handshake.auth?.token, SECRET);
    socket.userId = payload.id;
    next();
  } catch {
    next(new Error('Unauthorized'));
  }
});
io.on('connection', socket => socket.join(socket.userId));

app.use(express.static(path.join(root, 'dist')));
app.get('*', (_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')));

const port = process.env.PORT || 3000;
await initializeDatabase();
server.listen(port, '0.0.0.0', () => {
  console.log('Telegramx listening on ' + port);
  telegramPoll();
});

process.on('SIGTERM', async () => {
  await pool.end();
  process.exit(0);
});
