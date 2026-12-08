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

const PORT = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL;
const JWT_SECRET = process.env.JWT_SECRET;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';

if (!DATABASE_URL) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

if (!JWT_SECRET) {
  console.error('JWT_SECRET is not set');
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: false }
    : false
});

app.use(express.json({ limit: '10mb' }));

// DATABASE

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  
  await pool.query(`
  ALTER TABLE users
  ADD COLUMN IF NOT EXISTS profile_photo TEXT NOT NULL DEFAULT ''
`);
  
  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL REFERENCES users(id),
      receiver_id TEXT NOT NULL REFERENCES users(id),
      text TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);  const schemaCheck = await pool.query(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
    AND table_name = 'messages'
    ORDER BY ordinal_position
  `);

    console.log(
    'MESSAGES TABLE COLUMNS:',
    schemaCheck.rows.map(row => row.column_name)
  );

  // CHECK OLD MESSAGE USER REFERENCES
  
  const columnTypes = await pool.query(`
    SELECT column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
    AND table_name = 'messages'
    ORDER BY ordinal_position
  `);

  console.log('MESSAGE COLUMN TYPES:', columnTypes.rows);
    await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'messages'
        AND column_name = 'from_user'
      ) THEN
        ALTER TABLE messages RENAME COLUMN from_user TO sender_id;
      END IF;

      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'messages'
        AND column_name = 'to_user'
      ) THEN
        ALTER TABLE messages RENAME COLUMN to_user TO receiver_id;
      END IF;

      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'messages'
        AND column_name = 'message_text'
      ) THEN
        ALTER TABLE messages RENAME COLUMN message_text TO text;
      END IF;
    END $$;
  `);

    await pool.query(`
    DO $$
    BEGIN
      IF (
        SELECT data_type
        FROM information_schema.columns
        WHERE table_schema = 'public'
        AND table_name = 'messages'
        AND column_name = 'created_at'
      ) = 'bigint' THEN
        ALTER TABLE messages
        ALTER COLUMN created_at TYPE TIMESTAMPTZ
        USING to_timestamp(created_at / 1000.0);
      END IF;
    END $$;
  `);
  
  await pool.query(`
  ALTER TABLE messages
  ALTER COLUMN created_at SET DEFAULT NOW()
`);
  
  // ADVANCED MESSAGE FEATURES

  await pool.query(`
    ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS message_reactions (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (message_id, user_id)
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS message_reactions_message_idx
    ON message_reactions(message_id)
  `);

 await pool.query(`
    CREATE INDEX IF NOT EXISTS messages_pair_idx
    ON messages(sender_id, receiver_id, created_at)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS movies (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      url TEXT UNIQUE NOT NULL,
      added_by TEXT DEFAULT 'Telegram',
      thumbnail TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
}

// AUTHENTICATION

function makeToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username
    },
    JWT_SECRET,
    { expiresIn: '30d' }
  );
}

function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ')
    ? header.slice(7)
    : '';

  try {
    if (!token) {
      throw new Error('Missing token');
    }

    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({
      error: 'Please log in again'
    });
  }
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    profilePhoto: user.profile_photo || ''
  };
 }

// LINK INFORMATION

async function getLinkMetadata(url) {
  try {
    const parsed = new URL(url);

    if (
      parsed.hostname.includes('youtube.com') ||
      parsed.hostname === 'youtu.be'
    ) {
      const response = await fetch(
        'https://www.youtube.com/oembed?url=' +
        encodeURIComponent(url) +
        '&format=json'
      );

      if (response.ok) {
        const data = await response.json();

        return {
          title: data.title || url,
          thumbnail: data.thumbnail_url || ''
        };
      }
    }
  } catch (error) {
    console.error('Link metadata error:', error.message);
  }

  return {
    title: url,
    thumbnail: ''
  };
}

// MOVIES HUB

async function addMovie(title, url, addedBy = 'Telegram') {
  try {
    const parsed = new URL(url);

    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return null;
    }

    const metadata = await getLinkMetadata(url);

    const result = await pool.query(
      `INSERT INTO movies
       (id, title, url, added_by, thumbnail)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (url) DO NOTHING
       RETURNING *`,
      [
        randomUUID(),
        title || metadata.title || url,
        url,
        addedBy,
        metadata.thumbnail
      ]
    );

    return result.rows[0] || null;
  } catch (error) {
    console.error('Add movie error:', error.message);
    return null;
  }
}

// HEALTH CHECK

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');

    res.json({
      ok: true,
      database: 'connected'
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      error: 'Database connection failed'
    });
  }
});

// REGISTER

app.post('/api/register', async (req, res) => {
  try {
    const username = String(req.body.username || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!username || !email || !password) {
      return res.status(400).json({
        error: 'All fields are required'
      });
    }

    if (username.length < 3 || password.length < 6) {
      return res.status(400).json({
        error: 'Username must be at least 3 characters and password at least 6 characters'
      });
    }

    const existing = await pool.query(
      'SELECT id FROM users WHERE username = $1 OR email = $2',
      [username, email]
    );

    if (existing.rows.length) {
      return res.status(409).json({
        error: 'Username or email already exists'
      });
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const result = await pool.query(
      `INSERT INTO users (id, username, email, password)
       VALUES ($1, $2, $3, $4)
       RETURNING id, username, email`,
      [
        randomUUID(),
        username,
        email,
        hashedPassword
      ]
    );

    const user = result.rows[0];

    res.status(201).json({
      token: makeToken(user),
      user: publicUser(user)
    });
  } catch (error) {
    console.error('Register error:', error.message);

    res.status(500).json({
      error: 'Registration failed'
    });
  }
});

// LOGIN

app.post('/api/login', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    const result = await pool.query(
      'SELECT * FROM users WHERE email = $1',
      [email]
    );

    const user = result.rows[0];

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({
        error: 'Incorrect email or password'
      });
    }

    res.json({
      token: makeToken(user),
      user: publicUser(user)
    });
  } catch (error) {
    console.error('Login error:', error.message);

    res.status(500).json({
      error: 'Login failed'
    });
  }
});

// CURRENT USER

app.get('/api/me', auth, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, username, email, profile_photo FROM users WHERE id = $1',
      [req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        error: 'User not found'
      });
    }

    res.json({
      user: publicUser(result.rows[0])
    });
  } catch (error) {
    res.status(500).json({
      error: 'Could not load user'
    });
  }
});

// USERS / CONTACTS

app.get('/api/users', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, username, email, profile_photo
 FROM users
 WHERE id <> $1
 ORDER BY username ASC`,
      [req.user.id]
    );

    res.json({
  users: result.rows.map(user => ({
    ...publicUser(user),
    online: onlineUsers.has(user.id)
  }))
});
  
  } catch (error) {
    res.status(500).json({
      error: 'Could not load users'
    });
  }
});

// GET PRIVATE MESSAGES

app.get('/api/messages/:other', auth, async (req, res) => {
  try {
    const other = req.params.other;

    const result = await pool.query(
      `SELECT
         m.id,
         m.sender_id AS "senderId",
         m.receiver_id AS "receiverId",
         m.text,
         m.created_at AS "createdAt"
       FROM messages m
       WHERE
         (m.sender_id = $1 AND m.receiver_id = $2)
         OR
         (m.sender_id = $2 AND m.receiver_id = $1)
       ORDER BY m.created_at ASC
       LIMIT 500`,
      [req.user.id, other]
    );

    res.json({
      messages: result.rows
    });
  } catch (error) {
    console.error('Messages error:', error.message);

    res.status(500).json({
      error: 'Could not load messages'
    });
  }
});

// SEND PRIVATE MESSAGE

app.post('/api/messages', auth, async (req, res) => {
  try {
    const receiverId = String(req.body.receiverId || '');
    const messageText = String(req.body.text || '').trim();

    if (!receiverId || !messageText) {
      return res.status(400).json({
        error: 'Receiver and message are required'
      });
    }

    if (messageText.length > 10000) {
      return res.status(400).json({
        error: 'Message is too long'
      });
    }

    const receiver = await pool.query(
      'SELECT id FROM users WHERE id = $1',
      [receiverId]
    );

    if (!receiver.rows.length) {
      return res.status(404).json({
        error: 'User not found'
      });
    }

    const result = await pool.query(
      `INSERT INTO messages
       (id, sender_id, receiver_id, text)
       VALUES ($1, $2, $3, $4)
       RETURNING
         id,
         sender_id AS "senderId",
         receiver_id AS "receiverId",
         text,
         created_at AS "createdAt"`,
      [
        randomUUID(),
        req.user.id,
        receiverId,
        messageText
      ]
    );

    const message = result.rows[0];

    io.to(receiverId).emit('new_message', message);
    io.to(req.user.id).emit('new_message', message);

    res.status(201).json({
      message
    });
  } catch (error) {
    console.error('Send message error:', error.message);

    res.status(500).json({
      error: 'Could not send message'
    });
  }
});

// MOVIES LIST

app.get('/api/movies', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         id,
         title,
         url,
         added_by AS "addedBy",
         thumbnail,
         created_at AS "createdAt"
       FROM movies
       ORDER BY created_at DESC
       LIMIT 1000`
    );

    res.json({
      movies: result.rows
    });
  } catch (error) {
    res.status(500).json({
      error: 'Could not load movies'
    });
  }
});

// ADD MOVIE LINK

app.post('/api/movies', auth, async (req, res) => {
  try {
    const url = String(req.body.url || '').trim();
    const title = String(req.body.title || '').trim();

    if (!url) {
      return res.status(400).json({
        error: 'Movie link is required'
      });
    }

    const movie = await addMovie(
      title,
      url,
      req.user.username
    );

    if (!movie) {
      return res.status(409).json({
        error: 'Link already exists or is invalid'
      });
    }

    res.status(201).json({
      movie
    });
  } catch (error) {
    res.status(500).json({
      error: 'Could not add movie'
    });
  }
});

// TELEGRAM BOT STATUS

app.get('/api/telegram/status', auth, (req, res) => {
  res.json({
    connected: Boolean(TELEGRAM_BOT_TOKEN)
  });
});

// TELEGRAM BOT LINK COLLECTION

let telegramOffset = 0;
let telegramStarted = false;

async function telegramPoll() {
  if (!TELEGRAM_BOT_TOKEN || telegramStarted) {
    return;
  }

  telegramStarted = true;

  const api = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;

  try {
    // Remove any old webhook so polling can work.
    await fetch(`${api}/deleteWebhook?drop_pending_updates=false`);

    console.log('Telegram link collector started');

    while (true) {
      try {
        const response = await fetch(
          `${api}/getUpdates?offset=${telegramOffset}&timeout=30`,
          { signal: AbortSignal.timeout(40000) }
        );

        const data = await response.json();

        if (!data.ok) {
          console.error('Telegram error:', data.description);
          await new Promise(resolve => setTimeout(resolve, 5000));
          continue;
        }

        for (const update of data.result || []) {
          telegramOffset = update.update_id + 1;

          const message =
            update.message ||
            update.channel_post ||
            update.edited_message ||
            update.edited_channel_post;

          if (!message) continue;

          const textContent = message.text || message.caption || '';
          const links = textContent.match(/https?:\/\/[^\s]+/g) || [];

          for (const link of links) {
            const cleanLink = link.replace(/[),.!?]+$/, '');

            await addMovie(
              message.text || 'Movie link',
              cleanLink,
              'Telegram'
            );
          }
        }
      } catch (error) {
        console.error('Telegram polling error:', error);
console.error('Telegram error details:', error.cause);

        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  } catch (error) {
    console.error('Telegram startup error:', error.message);
    telegramStarted = false;
  }
}
// ONLINE USER TRACKING

const onlineUsers = new Map();

// SOCKET.IO AUTHENTICATION

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(new Error('Authentication required'));
    }

    socket.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    next(new Error('Invalid authentication'));
  }
});

// SOCKET.IO CONNECTIONS

io.on('connection', socket => {
  const userId = socket.user.id;

  socket.join(userId);

  if (!onlineUsers.has(userId)) {
    onlineUsers.set(userId, new Set());
  }

  onlineUsers.get(userId).add(socket.id);

  console.log('User connected:', userId);

  io.emit('user_status', {
    userId,
    online: true
  });

  socket.on('disconnect', () => {
    const connections = onlineUsers.get(userId);

    if (connections) {
      connections.delete(socket.id);

      if (connections.size === 0) {
        onlineUsers.delete(userId);

        io.emit('user_status', {
          userId,
          online: false
        });
      }
    }

    console.log('User disconnected:', userId);
  });
});


// SERVE FRONTEND

app.use(express.static(path.join(root, 'dist')));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return next();
  }

  res.sendFile(path.join(root, 'dist', 'index.html'), error => {
    if (error) {
      res.status(404).send('Telegramx frontend not found');
    }
  });
});

// START SERVER

async function startServer() {
  try {
    await initDatabase();

    server.listen(PORT, () => {
      console.log(`Telegramx server running on port ${PORT}`);

      if (TELEGRAM_BOT_TOKEN) {
        telegramPoll();
      } else {
        console.log('Telegram bot token is not set');
      }
    });
  } catch (error) {
    console.error('Server startup error:', error);
    process.exit(1);
  }
}

startServer();
