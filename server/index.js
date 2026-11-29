import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import { Server } from 'socket.io';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json({ limit: '1mb' }));

const DATABASE_URL = process.env.DATABASE_URL;
const SECRET = process.env.JWT_SECRET;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

if (!DATABASE_URL || !SECRET) {
  console.error('DATABASE_URL or JWT_SECRET is missing.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: false }
    : false
});

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message_text TEXT NOT NULL,
      created_at BIGINT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS messages_conversation_idx
      ON messages(sender_id, recipient_id, created_at);

    CREATE TABLE IF NOT EXISTS movies (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      url TEXT UNIQUE NOT NULL,
      added_by TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      thumbnail TEXT,
      source_title TEXT
    );
  `);

  console.log('PostgreSQL tables are ready.');
}

function makeToken(user) {
  return jwt.sign({ id: user.id }, SECRET, { expiresIn: '7d' });
}

function auth(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    req.user = jwt.verify(token, SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Please log in again.' });
  }
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    email: user.email
  };
}

async function getLinkMetadata(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();

    const isYouTube =
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtu.be' ||
      host === 'youtube-nocookie.com' ||
      host.endsWith('.youtube-nocookie.com');

    if (!isYouTube) return {};

    const endpoint =
      'https://www.youtube.com/oembed?format=json&url=' +
      encodeURIComponent(parsed.href);

    const response = await fetch(endpoint, {
      signal: AbortSignal.timeout(8000)
    });

    if (!response.ok) return {};

    const data = await response.json();

    return {
      title: typeof data.title === 'string'
        ? data.title.slice(0, 180)
        : undefined,
      thumbnail: typeof data.thumbnail_url === 'string'
        ? data.thumbnail_url
        : undefined,
      sourceTitle: typeof data.author_name === 'string'
        ? data.author_name.slice(0, 100)
        : undefined
    };
  } catch (error) {
    console.warn('Could not fetch link preview:', error.message);
    return {};
  }
} async function addMovie(title, url, addedBy = 'Telegram') {
  let parsed;

  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) return null;

  const normalizedUrl = parsed.href;

  const existing = await pool.query(
    'SELECT id FROM movies WHERE url = $1',
    [normalizedUrl]
  );

  if (existing.rowCount) return null;

  const metadata = await getLinkMetadata(normalizedUrl);

  const movie = {
    id: randomUUID(),
    title: metadata.title || String(title || 'Shared movie link').slice(0, 180),
    url: normalizedUrl,
    addedBy: String(addedBy || 'User').slice(0, 100),
    createdAt: Date.now(),
    ...(metadata.thumbnail ? { thumbnail: metadata.thumbnail } : {}),
    ...(metadata.sourceTitle ? { sourceTitle: metadata.sourceTitle } : {})
  };

  try {
    await pool.query(
      `INSERT INTO movies
       (id, title, url, added_by, created_at, thumbnail, source_title)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        movie.id,
        movie.title,
        movie.url,
        movie.addedBy,
        movie.createdAt,
        movie.thumbnail || null,
        movie.sourceTitle || null
      ]
    );

    return movie;
  } catch (error) {
    if (error.code === '23505') return null;
    throw error;
  }
}

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, database: 'connected' });
  } catch {
    res.status(503).json({
      ok: false,
      database: 'disconnected'
    });
  }
});

app.post('/api/register', async (req, res) => {
  try {
    const { username, email, password } = req.body || {};

    if (!username || !email || !password || password.length < 8) {
      return res.status(400).json({
        error: 'Enter a username, email and password of at least 8 characters.'
      });
    }

    const user = {
      id: randomUUID(),
      username: String(username).slice(0, 30),
      email: String(email).toLowerCase().trim(),
      password: await bcrypt.hash(password, 10)
    };

    await pool.query(
      `INSERT INTO users (id, username, email, password)
       VALUES ($1,$2,$3,$4)`,
      [user.id, user.username, user.email, user.password]
    );

    res.json({
      token: makeToken(user),
      user: publicUser(user)
    });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        error: 'That email is already registered.'
      });
    }

    console.error('Registration error:', error);
    res.status(500).json({ error: 'Could not create account.' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};

    const result = await pool.query(
      'SELECT * FROM users WHERE email = $1',
      [String(email || '').toLowerCase().trim()]
    );

    const user = result.rows[0];

    if (!user || !await bcrypt.compare(password || '', user.password)) {
      return res.status(401).json({
        error: 'Incorrect email or password.'
      });
    }

    res.json({
      token: makeToken(user),
      user: publicUser(user)
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Could not log in.' });
  }
});

app.get('/api/me', auth, async (req, res) => {
  const result = await pool.query(
    'SELECT id, username, email FROM users WHERE id = $1',
    [req.user.id]
  );

  if (!result.rowCount) {
    return res.status(401).json({ error: 'Account not found.' });
  }

  res.json({ user: publicUser(result.rows[0]) });
});

app.get('/api/users', auth, async (_req, res) => {
  const result = await pool.query(
    'SELECT id, username, email FROM users ORDER BY username'
  );

  res.json({ users: result.rows.map(publicUser) });
});app.get('/api/messages/:other', auth, async (req, res) => {
  const result = await pool.query(
    `SELECT id, sender_id AS "from", recipient_id AS "to",
            message_text AS text, created_at AS "createdAt"
     FROM messages
     WHERE (sender_id = $1 AND recipient_id = $2)
        OR (sender_id = $2 AND recipient_id = $1)
     ORDER BY created_at ASC`,
    [req.user.id, req.params.other]
  );

  res.json({
    messages: result.rows.map(message => ({
      ...message,
      createdAt: Number(message.createdAt)
    }))
  });
});

app.post('/api/messages', auth, async (req, res) => {
  try {
    const { to, text } = req.body || {};

    if (!to || !String(text || '').trim()) {
      return res.status(400).json({
        error: 'Choose a user and enter a message.'
      });
    }

    const recipient = await pool.query(
      'SELECT id FROM users WHERE id = $1',
      [to]
    );

    if (!recipient.rowCount) {
      return res.status(400).json({ error: 'User not found.' });
    }

    const message = {
      id: randomUUID(),
      from: req.user.id,
      to,
      text: String(text).slice(0, 4000),
      createdAt: Date.now()
    };

    await pool.query(
      `INSERT INTO messages
       (id, sender_id, recipient_id, message_text, created_at)
       VALUES ($1,$2,$3,$4,$5)`,
      [message.id, message.from, message.to, message.text, message.createdAt]
    );

    io.to(to).emit('message', message);

    res.json({ message });
  } catch (error) {
    console.error('Message error:', error);
    res.status(500).json({ error: 'Could not send message.' });
  }
});

app.get('/api/movies', auth, async (_req, res) => {
  const result = await pool.query(
    `SELECT id, title, url, added_by AS "addedBy",
            created_at AS "createdAt", thumbnail,
            source_title AS "sourceTitle"
     FROM movies ORDER BY created_at DESC`
  );

  res.json({
    movies: result.rows.map(movie => ({
      ...movie,
      createdAt: Number(movie.createdAt)
    }))
  });
});

app.post('/api/movies', auth, async (req, res) => {
  try {
    const { title, url } = req.body || {};

    if (!url) {
      return res.status(400).json({
        error: 'Enter a valid HTTP or HTTPS link.'
      });
    }

    const userResult = await pool.query(
      'SELECT username FROM users WHERE id = $1',
      [req.user.id]
    );

    const movie = await addMovie(
      title || 'Shared movie link',
      url,
      userResult.rows[0]?.username || 'User'
    );

    if (!movie) {
      return res.status(400).json({
        error: 'Enter a valid, new HTTP or HTTPS link.'
      });
    }

    res.json({ movie });
  } catch (error) {
    console.error('Movie error:', error);
    res.status(500).json({ error: 'Could not save link.' });
  }
});

app.get('/api/telegram/status', auth, (_req, res) => {
  res.json({
    configured: Boolean(TELEGRAM_BOT_TOKEN),
    message: TELEGRAM_BOT_TOKEN
      ? 'Telegram bot collector is configured.'
      : 'Add TELEGRAM_BOT_TOKEN in your hosting environment.'
  });
});

async function telegramPoll() {
  if (!TELEGRAM_BOT_TOKEN) {
    console.log('Telegram collector disabled: TELEGRAM_BOT_TOKEN is not set.');
    return;
  }

  const endpoint = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;
  let offset = 0;

  console.log('Telegram movie-link collector started.');

  while (true) {
    try {
      const response = await fetch(
        `${endpoint}/getUpdates?timeout=25&offset=${offset}&allowed_updates=%5B%22message%22%2C%22channel_post%22%5D`,
        { signal: AbortSignal.timeout(35000) }
      );

      const data = await response.json();

      if (!data.ok) {
        throw new Error(data.description || 'Telegram getUpdates failed');
      }

      for (const update of data.result || []) {
        offset = update.update_id + 1;

        const msg = update.message || update.channel_post;
        const body = msg?.text || msg?.caption || '';
        const urls = body.match(/https?:\/\/[^\s<>]+/gi) || [];

        for (const raw of urls) {
          const url = raw.replace(/[),.!?]+$/, '');
          const title = body.replace(raw, '').trim().slice(0, 180) ||
            'Shared movie link';

          const movie = await addMovie(
            title,
            url,
            msg.chat?.title || msg.chat?.username || 'Telegram'
          );

          if (movie) console.log('Saved Telegram link:', movie.title);
        }
      }
    } catch (error) {
      console.error('Telegram collector error:', error.message);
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

io.on('connection', socket => {
  socket.join(socket.userId);
});

app.use(express.static(path.join(root, 'dist')));

app.get('*', (_req, res) => {
  res.sendFile(path.join(root, 'dist', 'index.html'));
});

const port = process.env.PORT || 3000;

await initDatabase();

server.listen(port, '0.0.0.0', () => {
  console.log(`Telegramx listening on ${port}`);
  telegramPoll();
});
