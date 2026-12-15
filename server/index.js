import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  randomUUID,
  createHash,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  scryptSync
} from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import { Server } from 'socket.io';
import teleproto from 'teleproto';
import teleprotoSessions from 'teleproto/sessions';

const { TelegramClient } = teleproto;
const { StringSession } = teleprotoSessions;

const { Pool } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL;
const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_API_ID = Number(process.env.TELEGRAM_API_ID || 0);
const TELEGRAM_API_HASH = process.env.TELEGRAM_API_HASH || '';

const CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME;
const CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY;
const CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET;

if (!DATABASE_URL || !JWT_SECRET) {
  console.error('DATABASE_URL or JWT_SECRET is missing');
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production'
    ? { rejectUnauthorized: false }
    : false
});

app.use(express.json({ limit: '70mb' }));

const onlineUsers = new Map();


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
  `);

  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'messages'
        AND column_name = 'from_user'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'messages'
        AND column_name = 'sender_id'
      ) THEN
        ALTER TABLE messages RENAME COLUMN from_user TO sender_id;
      END IF;

      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'messages'
        AND column_name = 'to_user'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'messages'
        AND column_name = 'receiver_id'
      ) THEN
        ALTER TABLE messages RENAME COLUMN to_user TO receiver_id;
      END IF;

      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'messages'
        AND column_name = 'message_text'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'messages'
        AND column_name = 'text'
      ) THEN
        ALTER TABLE messages RENAME COLUMN message_text TO text;
      END IF;
    END $$;
  `);

  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'messages'
        AND column_name = 'created_at'
        AND data_type = 'bigint'
      ) THEN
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

  await pool.query(`
    ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS message_type TEXT NOT NULL DEFAULT 'text',
    ADD COLUMN IF NOT EXISTS media_url TEXT,
    ADD COLUMN IF NOT EXISTS media_public_id TEXT,
    ADD COLUMN IF NOT EXISTS photo_mode TEXT NOT NULL DEFAULT 'keep',
    ADD COLUMN IF NOT EXISTS viewed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS view_count INTEGER NOT NULL DEFAULT 0
  `);
  
  // TEMPORARY MESSAGE DELETION
  await pool.query(`
    ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS deleted_for_everyone_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS delete_undo_until TIMESTAMPTZ
  `);

  // DELETE FOR ME
  await pool.query(`
    CREATE TABLE IF NOT EXISTS message_user_deletions (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      deleted_at TIMESTAMPTZ DEFAULT NOW(),
      undo_until TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (message_id, user_id)
    )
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
      await pool.query(`
    CREATE TABLE IF NOT EXISTS telegram_connections (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      encrypted_session TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // FIX MOVIES CREATED_AT COLUMN

  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'movies'
          AND column_name = 'created_at'
          AND data_type = 'bigint'
      ) THEN
        ALTER TABLE movies
        ALTER COLUMN created_at TYPE TIMESTAMPTZ
        USING to_timestamp(created_at / 1000.0);
      END IF;
    END $$;
  `);

  await pool.query(`
    ALTER TABLE movies
    ALTER COLUMN created_at SET DEFAULT NOW()
  `);

  console.log('Movies timestamp migration completed');

  console.log('Telegramx database initialized successfully');
}

  
// AUTHENTICATION

function makeToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username },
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
    if (!token) throw new Error('Missing token');
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Please log in again' });
  }
}

function adminAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ')
    ? header.slice(7)
    : '';

  try {
    if (!token) throw new Error('Missing token');

    const decoded = jwt.verify(token, JWT_SECRET);

    if (decoded.role !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }

    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Admin authentication required' });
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

function notifyMessageUsers(message, event, payload) {
  io.to(message.sender_id).emit(event, payload);
  io.to(message.receiver_id).emit(event, payload);
}


// CLOUDINARY PHOTO UPLOAD

function cloudinaryReady() {
  return Boolean(
    CLOUDINARY_CLOUD_NAME &&
    CLOUDINARY_API_KEY &&
    CLOUDINARY_API_SECRET
  );
}

function cloudinarySignature(params) {
  const text = Object.keys(params)
    .sort()
    .map(key => `${key}=${params[key]}`)
    .join('&');

  return createHash('sha1')
    .update(text + CLOUDINARY_API_SECRET)
    .digest('hex');
}

async function uploadPhoto(dataUri) {
  if (!cloudinaryReady()) {
    throw new Error('Cloudinary is not configured');
  }

  if (typeof dataUri !== 'string') {
    throw new Error('Photo data is missing');
  }

  const match = dataUri.match(
    /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/
  );

  if (!match) {
    throw new Error('Only JPG, PNG and WEBP photos are supported');
  }

  const mimeType = match[1];
  const base64 = match[2];

  const size = Buffer.byteLength(base64, 'base64');

  if (!size || size > 8 * 1024 * 1024) {
    throw new Error('Photo must be smaller than 8 MB');
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = 'telegramx/photos';

  const params = { folder, timestamp };
  const signature = cloudinarySignature(params);

  const form = new URLSearchParams();

  form.set('file', dataUri);
  form.set('api_key', CLOUDINARY_API_KEY);
  form.set('timestamp', String(timestamp));
  form.set('folder', folder);
  form.set('signature', signature);

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: form.toString()
    }
  );

  const result = await response.json();

  if (!response.ok || !result.secure_url) {
    console.error('Cloudinary upload error:', result);
    throw new Error('Photo upload failed');
  }

  return {
    url: result.secure_url,
    publicId: result.public_id,
    mimeType
  };
}


// CLOUDINARY VIDEO UPLOAD

async function uploadVideo(dataUri) {
  if (!cloudinaryReady()) {
    throw new Error('Cloudinary is not configured');
  }

  if (typeof dataUri !== 'string') {
    throw new Error('Video data is missing');
  }

  const match = dataUri.match(
    /^data:(video\/(?:mp4|quicktime|webm));base64,([A-Za-z0-9+/=]+)$/
  );

  if (!match) {
    throw new Error('Only MP4, MOV and WEBM videos are supported');
  }

  const mimeType = match[1];
  const base64 = match[2];

  const size = Buffer.byteLength(base64, 'base64');

  if (!size || size > 50 * 1024 * 1024) {
    throw new Error('Video must be smaller than 50 MB');
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = 'telegramx/videos';

  const params = { folder, timestamp };
  const signature = cloudinarySignature(params);

  const form = new FormData();

  form.append('file', dataUri);
  form.append('api_key', CLOUDINARY_API_KEY);
  form.append('timestamp', String(timestamp));
  form.append('folder', folder);
  form.append('signature', signature);

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/video/upload`,
    {
      method: 'POST',
      body: form
    }
  );

  const result = await response.json();

  if (!response.ok || !result.secure_url) {
    console.error('Cloudinary video error:', result);
    throw new Error(result.error?.message || 'Video upload failed');
  }

  return {
    url: result.secure_url,
    publicId: result.public_id,
    mimeType
  };
}

// CLOUDINARY VOICE UPLOAD

async function uploadVoice(dataUri) {
  if (!cloudinaryReady()) {
    throw new Error('Cloudinary is not configured');
  }

  if (typeof dataUri !== 'string') {
    throw new Error('Voice data is missing');
  }

    const match = dataUri.match(
    /^data:(audio\/(?:webm|ogg|mp4|mpeg|wav)(?:;codecs=[a-z0-9._-]+)?);base64,([A-Za-z0-9+/=]+)$/i
  );

  if (!match) {
    throw new Error('Unsupported voice recording format');
  }

  const mimeType = match[1];
  const base64 = match[2];

  const size = Buffer.byteLength(base64, 'base64');

  if (!size || size > 10 * 1024 * 1024) {
    throw new Error('Voice recording must be smaller than 10 MB');
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = 'telegramx/voice';

  const params = { folder, timestamp };
  const signature = cloudinarySignature(params);

  const form = new FormData();

  form.append('file', dataUri);
  form.append('api_key', CLOUDINARY_API_KEY);
  form.append('timestamp', String(timestamp));
  form.append('folder', folder);
  form.append('signature', signature);

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/video/upload`,
    {
      method: 'POST',
      body: form
    }
  );

  const result = await response.json();

  if (!response.ok || !result.secure_url) {
    console.error('Cloudinary voice error:', result);
    throw new Error(result.error?.message || 'Voice upload failed');
  }

  return {
    url: result.secure_url,
    publicId: result.public_id,
    mimeType
  };
}

// LINK METADATA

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

  return { title: url, thumbnail: '' };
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
       (id, title, url, added_by, thumbnail, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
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

// HEALTH

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');

    res.json({
      ok: true,
      database: 'connected',
      cloudinary: cloudinaryReady()
    });
  } catch (error) {
    console.error('Health check error:', error.message);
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
      return res.status(400).json({ error: 'All fields are required' });
    }

    if (username.length < 3 || password.length < 6) {
      return res.status(400).json({
        error: 'Username must be at least 3 characters and password at least 6 characters'
      });
    }

    if (username.length > 30 || email.length > 254) {
      return res.status(400).json({ error: 'Username or email is too long' });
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
       RETURNING id, username, email, profile_photo`,
      [randomUUID(), username, email, hashedPassword]
    );

    const user = result.rows[0];

    res.status(201).json({
      token: makeToken(user),
      user: publicUser(user)
    });
  } catch (error) {
    console.error('Register error:', error.message);

    if (error.code === '23505') {
      return res.status(409).json({
        error: 'Username or email already exists'
      });
    }

    res.status(500).json({ error: 'Registration failed' });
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
    res.status(500).json({ error: 'Login failed' });
  }
});

// ADMIN LOGIN

app.post('/api/admin/login', async (req, res) => {
  try {
    const email = String(req.body.email || '')
      .trim()
      .toLowerCase();

    const password = String(req.body.password || '');

    if (!ADMIN_EMAIL || !ADMIN_PASSWORD_HASH) {
      return res.status(500).json({
        error: 'Admin login is not configured'
      });
    }

    const emailMatches =
      email === ADMIN_EMAIL.trim().toLowerCase();

    const passwordMatches =
      await bcrypt.compare(password, ADMIN_PASSWORD_HASH);

    if (!emailMatches || !passwordMatches) {
      return res.status(401).json({
        error: 'Incorrect admin email or password'
      });
    }

    const token = jwt.sign(
      { role: 'admin', email: ADMIN_EMAIL },
      JWT_SECRET,
      { expiresIn: '12h' }
    );

    res.json({
      token,
      admin: {
        email: ADMIN_EMAIL
      }
    });

  } catch (error) {
    console.error('Admin login error:', error.message);

    res.status(500).json({
      error: 'Admin login failed'
    });
  }
});

// VERIFY ADMIN SESSION

app.get('/api/admin/me', adminAuth, (req, res) => {
  res.json({
    authenticated: true,
    email: req.user.email
  });
});

// CURRENT USER

app.get('/api/me', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, username, email, profile_photo
       FROM users WHERE id = $1`,
      [req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({ user: publicUser(result.rows[0]) });
  } catch (error) {
    console.error('Current user error:', error.message);
    res.status(500).json({ error: 'Could not load user' });
  }
});


// USERS

app.get('/api/users', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, username, email, profile_photo
       FROM users WHERE id <> $1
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
    console.error('Users error:', error.message);
    res.status(500).json({ error: 'Could not load users' });
  }
});


// GET PRIVATE MESSAGES

app.get('/api/messages/:other', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         m.id,
         m.sender_id AS "senderId",
         m.receiver_id AS "receiverId",
         m.text AS "originalText",
         CASE
           WHEN m.deleted_for_everyone_at IS NOT NULL
             OR mud.message_id IS NOT NULL
           THEN 'This message was deleted'
           ELSE m.text
         END AS text,

         m.created_at AS "createdAt",
         m.edited_at AS "editedAt",

         CASE
           WHEN m.deleted_for_everyone_at IS NOT NULL
             THEN m.deleted_for_everyone_at
           WHEN mud.message_id IS NOT NULL
             THEN mud.deleted_at
           ELSE m.deleted_at
         END AS "deletedAt",

         CASE
           WHEN m.deleted_for_everyone_at IS NOT NULL
             THEN m.delete_undo_until
           WHEN mud.message_id IS NOT NULL
             THEN mud.undo_until
           ELSE NULL
         END AS "undoUntil",

         CASE
           WHEN m.deleted_for_everyone_at IS NOT NULL
             THEN 'everyone'
           WHEN mud.message_id IS NOT NULL
             THEN 'me'
           ELSE NULL
         END AS "deletionScope",

         m.read_at AS "readAt",
         m.message_type AS "messageType",
         m.photo_mode AS "photoMode",
         m.viewed_at AS "viewedAt",
         m.view_count AS "viewCount",

         CASE
  WHEN m.deleted_at IS NOT NULL
  THEN NULL
  WHEN m.message_type = 'photo'
    AND m.photo_mode <> 'keep'
  THEN NULL
  ELSE m.media_url
END AS "mediaUrl",

         COALESCE(
           (
             SELECT json_agg(
               json_build_object(
                 'userId', r.user_id,
                 'emoji', r.emoji
               )
             )
             FROM message_reactions r
             WHERE r.message_id = m.id
           ),
           '[]'::json
         ) AS reactions

       FROM messages m

       LEFT JOIN message_user_deletions mud
         ON mud.message_id = m.id
         AND mud.user_id = $1

       WHERE
         (
           (m.sender_id = $1 AND m.receiver_id = $2)
           OR
           (m.sender_id = $2 AND m.receiver_id = $1)
         )
         AND (
           m.deleted_for_everyone_at IS NULL
           OR m.delete_undo_until > NOW()
         )
         AND (
           mud.message_id IS NULL
           OR mud.undo_until > NOW()
         )

       ORDER BY m.created_at ASC
       LIMIT 500`,
      [req.user.id, req.params.other]
    );

    res.json({ messages: result.rows });

  } catch (error) {
    console.error('Messages error:', error.message);
    res.status(500).json({
      error: 'Could not load messages'
    });
  }
});


// SEND TEXT MESSAGE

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
      return res.status(400).json({ error: 'Message is too long' });
    }

    if (receiverId === req.user.id) {
      return res.status(400).json({
        error: 'You cannot message yourself here'
      });
    }

    const receiver = await pool.query(
      'SELECT id FROM users WHERE id = $1',
      [receiverId]
    );

    if (!receiver.rows.length) {
      return res.status(404).json({ error: 'User not found' });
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
         created_at AS "createdAt",
         edited_at AS "editedAt",
         deleted_at AS "deletedAt",
         read_at AS "readAt"`,
      [randomUUID(), req.user.id, receiverId, messageText]
    );

    const message = { ...result.rows[0], reactions: [] };

    io.to(receiverId).emit('new_message', message);
    io.to(req.user.id).emit('new_message', message);

    res.status(201).json({ message });
  } catch (error) {
    console.error('Send message error:', error.message);
    res.status(500).json({ error: 'Could not send message' });
  }
});


// SEND PHOTO MESSAGE

app.post('/api/photos', auth, async (req, res) => {
  try {
    const receiverId = String(req.body.receiverId || '');
    const imageData = req.body.imageData;
    const mode = String(req.body.mode || 'keep');

    if (!receiverId || !imageData) {
      return res.status(400).json({
        error: 'Receiver and photo are required'
      });
    }

    if (receiverId === req.user.id) {
      return res.status(400).json({
        error: 'You cannot send a photo to yourself here'
      });
    }

    if (!['keep', 'allow_replay', 'view_once'].includes(mode)) {
      return res.status(400).json({
        error: 'Invalid photo mode'
      });
    }

    const receiver = await pool.query(
      'SELECT id FROM users WHERE id = $1',
      [receiverId]
    );

    if (!receiver.rows.length) {
      return res.status(404).json({ error: 'User not found' });
    }

    const uploaded = await uploadPhoto(imageData);

    const result = await pool.query(
      `INSERT INTO messages
       (
         id, sender_id, receiver_id, text,
         message_type, media_url, media_public_id, photo_mode
       )
       VALUES ($1, $2, $3, $4, 'photo', $5, $6, $7)
       RETURNING
         id,
         sender_id AS "senderId",
         receiver_id AS "receiverId",
         text,
         created_at AS "createdAt",
         message_type AS "messageType",
         photo_mode AS "photoMode",
         view_count AS "viewCount"`,
      [
        randomUUID(),
        req.user.id,
        receiverId,
        '📷 Photo',
        uploaded.url,
        uploaded.publicId,
        mode
      ]
    );

    const message = {
      ...result.rows[0],
      mediaUrl: mode === 'keep' ? uploaded.url : null,
      reactions: []
    };

    io.to(receiverId).emit('new_message', message);
    io.to(req.user.id).emit('new_message', message);

    res.status(201).json({ message });
  } catch (error) {
    console.error('Photo upload error:', error.message);

    res.status(400).json({
      error: error.message || 'Could not upload photo'
    });
  }
});

 // SEND VIDEO MESSAGE

app.post('/api/videos', auth, async (req, res) => {
  try {
    const receiverId = String(req.body.receiverId || '');
    const videoData = req.body.videoData;

    if (!receiverId || !videoData) {
      return res.status(400).json({
        error: 'Receiver and video are required'
      });
    }

    if (receiverId === req.user.id) {
      return res.status(400).json({
        error: 'You cannot send a video to yourself here'
      });
    }

    const receiver = await pool.query(
      'SELECT id FROM users WHERE id = $1',
      [receiverId]
    );

    if (!receiver.rows.length) {
      return res.status(404).json({ error: 'User not found' });
    }

    const uploaded = await uploadVideo(videoData);

    const result = await pool.query(
      `INSERT INTO messages
       (
         id, sender_id, receiver_id, text,
         message_type, media_url, media_public_id
       )
       VALUES ($1, $2, $3, $4, 'video', $5, $6)
       RETURNING
         id,
         sender_id AS "senderId",
         receiver_id AS "receiverId",
         text,
         created_at AS "createdAt",
         message_type AS "messageType"`
      ,
      [
        randomUUID(),
        req.user.id,
        receiverId,
        '🎥 Video',
        uploaded.url,
        uploaded.publicId
      ]
    );

    const message = {
      ...result.rows[0],
      mediaUrl: uploaded.url,
      reactions: []
    };

    io.to(receiverId).emit('new_message', message);
    io.to(req.user.id).emit('new_message', message);

    res.status(201).json({ message });

  } catch (error) {
    console.error('Video upload error:', error);

    res.status(400).json({
      error: error.message || 'Could not upload video'
    });
  }
});

// SEND VOICE MESSAGE

app.post('/api/voice', auth, async (req, res) => {
  try {
    const receiverId = String(req.body.receiverId || '');
    const voiceData = req.body.voiceData;

    if (!receiverId || !voiceData) {
      return res.status(400).json({
        error: 'Receiver and voice recording are required'
      });
    }

    if (receiverId === req.user.id) {
      return res.status(400).json({
        error: 'You cannot send a voice message to yourself here'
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

    const uploaded = await uploadVoice(voiceData);

    const result = await pool.query(
      `INSERT INTO messages
       (
         id, sender_id, receiver_id, text,
         message_type, media_url, media_public_id
       )
       VALUES ($1, $2, $3, $4, 'voice', $5, $6)
       RETURNING
         id,
         sender_id AS "senderId",
         receiver_id AS "receiverId",
         text,
         created_at AS "createdAt",
         message_type AS "messageType"`,
      [
        randomUUID(),
        req.user.id,
        receiverId,
        '🎙️ Voice message',
        uploaded.url,
        uploaded.publicId
      ]
    );

    const message = {
      ...result.rows[0],
      mediaUrl: uploaded.url,
      reactions: []
    };

    io.to(receiverId).emit('new_message', message);
    io.to(req.user.id).emit('new_message', message);

    res.status(201).json({ message });

  } catch (error) {
    console.error('Voice upload error:', error);

    res.status(400).json({
      error: error.message || 'Could not upload voice message'
    });
  }
});

// VIEW OR REPLAY A PHOTO

app.post('/api/messages/:id/view-photo', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT *
       FROM messages
       WHERE id = $1
         AND message_type = 'photo'
         AND deleted_at IS NULL
         AND (sender_id = $2 OR receiver_id = $2)`,
      [req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Photo not found' });
    }

    const photo = result.rows[0];

    // Sender can preview their own sent photo.

    if (photo.sender_id === req.user.id) {
      return res.json({
        mediaUrl: photo.media_url,
        photoMode: photo.photo_mode
      });
    }

    if (photo.photo_mode === 'keep') {
      return res.json({
        mediaUrl: photo.media_url,
        photoMode: 'keep'
      });
    }

    if (
      photo.photo_mode === 'view_once' &&
      photo.viewed_at
    ) {
      return res.status(410).json({
        error: 'This photo has already been viewed'
      });
    }

    if (
      photo.photo_mode === 'allow_replay' &&
      photo.view_count >= 2
    ) {
      return res.status(410).json({
        error: 'This photo has reached its replay limit'
      });
    }

    const updated = await pool.query(
      `UPDATE messages
       SET
         viewed_at = COALESCE(viewed_at, NOW()),
         view_count = view_count + 1
       WHERE id = $1
         AND receiver_id = $2
         AND deleted_at IS NULL
         AND (
           photo_mode = 'allow_replay'
           OR (photo_mode = 'view_once' AND viewed_at IS NULL)
         )
         AND (
           photo_mode <> 'allow_replay'
           OR view_count < 2
         )
       RETURNING media_url, photo_mode, view_count`,
      [req.params.id, req.user.id]
    );

    if (!updated.rows.length) {
      return res.status(410).json({
        error: 'This photo is no longer available'
      });
    }

    const opened = updated.rows[0];

    const notification = {
      messageId: req.params.id,
      viewCount: opened.view_count,
      photoMode: opened.photo_mode
    };

    const original = {
      sender_id: photo.sender_id,
      receiver_id: photo.receiver_id
    };

    notifyMessageUsers(original, 'photo_viewed', notification);

    res.json({
      mediaUrl: opened.media_url,
      photoMode: opened.photo_mode,
      viewCount: opened.view_count
    });
  } catch (error) {
    console.error('View photo error:', error.message);
    res.status(500).json({ error: 'Could not open photo' });
  }
});


// EDIT MESSAGE

app.patch('/api/messages/:id', auth, async (req, res) => {
  try {
    const newText = String(req.body.text || '').trim();

    if (!newText || newText.length > 10000) {
      return res.status(400).json({
        error: 'Message must contain 1 to 10000 characters'
      });
    }

    const result = await pool.query(
      `UPDATE messages
       SET text = $1, edited_at = NOW()
       WHERE id = $2
         AND sender_id = $3
         AND deleted_at IS NULL
         AND message_type = 'text'
       RETURNING
         id,
         sender_id AS "senderId",
         receiver_id AS "receiverId",
         text,
         created_at AS "createdAt",
         edited_at AS "editedAt",
         deleted_at AS "deletedAt",
         read_at AS "readAt"`,
      [newText, req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        error: 'Message not found or you cannot edit it'
      });
    }

    const message = result.rows[0];

    notifyMessageUsers(
      {
        sender_id: message.senderId,
        receiver_id: message.receiverId
      },
      'message_updated',
      { message }
    );

    res.json({ message });
  } catch (error) {
    console.error('Edit message error:', error.message);
    res.status(500).json({ error: 'Could not edit message' });
  }
});


// DELETE MESSAGE: FOR ME OR FOR EVERYONE

app.delete('/api/messages/:id', auth, async (req, res) => {
  try {
    const { scope } = req.body;

    if (!['me', 'everyone'].includes(scope)) {
      return res.status(400).json({
        error: 'Choose me or everyone'
      });
    }

    const found = await pool.query(
      `SELECT *
       FROM messages
       WHERE id = $1
         AND (sender_id = $2 OR receiver_id = $2)
       LIMIT 1`,
      [req.params.id, req.user.id]
    );

    if (!found.rows.length) {
      return res.status(404).json({
        error: 'Message not found'
      });
    }

    const message = found.rows[0];

    if (
      message.deleted_at ||
      message.deleted_for_everyone_at
    ) {
      return res.status(400).json({
        error: 'Message is already deleted'
      });
    }

    const deletedAt = new Date();
    const undoUntil = new Date(
      deletedAt.getTime() + 5000
    );

    // DELETE FOR ME
    if (scope === 'me') {
      await pool.query(
        `INSERT INTO message_user_deletions
          (message_id, user_id, deleted_at, undo_until)
         VALUES ($1, $2, NOW(), NOW() + INTERVAL '5 seconds')
         ON CONFLICT (message_id, user_id)
         DO UPDATE SET
           deleted_at = NOW(),
           undo_until = NOW() + INTERVAL '5 seconds'`,
        [req.params.id, req.user.id]
      );

      io.to(String(req.user.id)).emit('message_deleted', {
        messageId: message.id,
        scope: 'me',
        userId: req.user.id,
        deletedAt,
        undoUntil
      });

      return res.json({
        success: true,
        scope: 'me',
        undoUntil
      });
    }

    // DELETE FOR EVERYONE
    if (message.sender_id !== req.user.id) {
      return res.status(403).json({
        error: 'Only the sender can delete for everyone'
      });
    }

    const result = await pool.query(
      `UPDATE messages
       SET
         deleted_for_everyone_at = NOW(),
         delete_undo_until = NOW() + INTERVAL '5 seconds'
       WHERE id = $1
         AND sender_id = $2
         AND deleted_for_everyone_at IS NULL
         AND deleted_at IS NULL
       RETURNING id, sender_id, receiver_id`,
      [req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(400).json({
        error: 'Could not delete this message'
      });
    }

    const deletedMessage = result.rows[0];

    const payload = {
      messageId: deletedMessage.id,
      scope: 'everyone',
      deletedAt,
      undoUntil
    };

    io.to(String(deletedMessage.sender_id))
      .emit('message_deleted', payload);

    io.to(String(deletedMessage.receiver_id))
      .emit('message_deleted', payload);

    return res.json({
      success: true,
      scope: 'everyone',
      undoUntil
    });

  } catch (error) {
    console.error('Delete message error:', error);

    res.status(500).json({
      error: 'Could not delete message'
    });
  }
});

// UNDO MESSAGE DELETION

app.post('/api/messages/:id/undo-delete', auth, async (req, res) => {
  try {
    const { scope } = req.body;

    if (!['me', 'everyone'].includes(scope)) {
      return res.status(400).json({
        error: 'Invalid deletion scope'
      });
    }

    // UNDO DELETE FOR ME
    if (scope === 'me') {
      const result = await pool.query(
        `DELETE FROM message_user_deletions
         WHERE message_id = $1
           AND user_id = $2
           AND undo_until > NOW()
         RETURNING message_id`,
        [req.params.id, req.user.id]
      );

      if (!result.rows.length) {
        return res.status(400).json({
          error: 'Undo time has expired'
        });
      }

      io.to(String(req.user.id)).emit('message_restored', {
        messageId: req.params.id,
        scope: 'me'
      });

      return res.json({
        success: true,
        scope: 'me'
      });
    }

    // UNDO DELETE FOR EVERYONE
    const result = await pool.query(
      `UPDATE messages
       SET
         deleted_for_everyone_at = NULL,
         delete_undo_until = NULL
       WHERE id = $1
         AND sender_id = $2
         AND deleted_for_everyone_at IS NOT NULL
         AND delete_undo_until > NOW()
       RETURNING id, sender_id, receiver_id`,
      [req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(400).json({
        error: 'Undo time has expired or you cannot restore this message'
      });
    }

    const message = result.rows[0];

    const payload = {
      messageId: message.id,
      scope: 'everyone'
    };

    io.to(String(message.sender_id))
      .emit('message_restored', payload);

    io.to(String(message.receiver_id))
      .emit('message_restored', payload);

    return res.json({
      success: true,
      scope: 'everyone'
    });

  } catch (error) {
    console.error('Undo deletion error:', error);

    res.status(500).json({
      error: 'Could not restore message'
    });
  }
});


// REACTIONS

app.post('/api/messages/:id/reaction', auth, async (req, res) => {
  try {
    const emoji = String(req.body.emoji || '').trim();

    if (!emoji || emoji.length > 32) {
      return res.status(400).json({
        error: 'A valid reaction is required'
      });
    }

    const messageResult = await pool.query(
      `SELECT id, sender_id, receiver_id
       FROM messages
       WHERE id = $1
         AND deleted_at IS NULL
         AND (sender_id = $2 OR receiver_id = $2)`,
      [req.params.id, req.user.id]
    );

    if (!messageResult.rows.length) {
      return res.status(404).json({ error: 'Message not found' });
    }

    const message = messageResult.rows[0];

    const existing = await pool.query(
      `SELECT emoji FROM message_reactions
       WHERE message_id = $1 AND user_id = $2`,
      [req.params.id, req.user.id]
    );

    if (existing.rows.length && existing.rows[0].emoji === emoji) {
      await pool.query(
        `DELETE FROM message_reactions
         WHERE message_id = $1 AND user_id = $2`,
        [req.params.id, req.user.id]
      );
    } else {
      await pool.query(
        `INSERT INTO message_reactions
         (message_id, user_id, emoji)
         VALUES ($1, $2, $3)
         ON CONFLICT (message_id, user_id)
         DO UPDATE SET emoji = EXCLUDED.emoji, created_at = NOW()`,
        [req.params.id, req.user.id, emoji]
      );
    }

    const reactionsResult = await pool.query(
      `SELECT user_id AS "userId", emoji
       FROM message_reactions WHERE message_id = $1`,
      [req.params.id]
    );

    notifyMessageUsers(message, 'message_reaction', {
      messageId: req.params.id,
      reactions: reactionsResult.rows
    });

    res.json({
      success: true,
      messageId: req.params.id,
      reactions: reactionsResult.rows
    });
  } catch (error) {
    console.error('Reaction error:', error.message);
    res.status(500).json({ error: 'Could not update reaction' });
  }
});


// READ RECEIPTS

app.post('/api/messages/:other/read', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE messages
       SET read_at = NOW()
       WHERE sender_id = $1
         AND receiver_id = $2
         AND read_at IS NULL
         AND deleted_at IS NULL
       RETURNING id`,
      [req.params.other, req.user.id]
    );

    const messageIds = result.rows.map(row => row.id);

    if (messageIds.length) {
      io.to(req.params.other).emit('messages_read', {
        readerId: req.user.id,
        messageIds
      });
    }

    res.json({ success: true, messageIds });
  } catch (error) {
    console.error('Read receipt error:', error.message);
    res.status(500).json({
      error: 'Could not mark messages as read'
    });
  }
});


// MOVIES

app.get('/api/movies', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         id, title, url,
         added_by AS "addedBy",
         thumbnail,
         created_at AS "createdAt"
       FROM movies
       ORDER BY created_at DESC
       LIMIT 1000`
    );

    res.json({ movies: result.rows });
  } catch (error) {
    console.error('Movies error:', error.message);
    res.status(500).json({ error: 'Could not load movies' });
  }
});

app.post('/api/movies', adminAuth, async (req, res) => {
  try {
    const url = String(req.body.url || '').trim();
    const title = String(req.body.title || '').trim();

    if (!url) {
      return res.status(400).json({
        error: 'Movie link is required'
      });
    }

    const movie = await addMovie(title, url, req.user.username);

    if (!movie) {
      return res.status(409).json({
        error: 'Link already exists or is invalid'
      });
    }

    res.status(201).json({ movie });
  } catch (error) {
    console.error('Add movie route error:', error.message);
    res.status(500).json({ error: 'Could not add movie' });
  }
});


// TELEGRAM STATUS

app.get('/api/telegram/status', auth, (req, res) => {
  res.json({ connected: Boolean(TELEGRAM_BOT_TOKEN) });
});

// TELEGRAM LINK COLLECTOR

let telegramOffset = 0;
let telegramStarted = false;

const telegramSleep = (ms) =>
  new Promise(resolve => setTimeout(resolve, ms));

async function telegramRequest(method, params = {}, timeout = 15000) {
  const api = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;

  const query = new URLSearchParams(params).toString();

  const response = await fetch(
    `${api}/${method}?${query}`,
    {
      signal: AbortSignal.timeout(timeout)
    }
  );

  const responseText = await response.text();

  let data;

  try {
    data = JSON.parse(responseText);
  } catch {
    throw new Error(
      `Telegram returned invalid JSON. HTTP ${response.status}`
    );
  }

  if (!response.ok || !data.ok) {
    throw new Error(
      `Telegram API ${method} failed: ${
        data.description || response.status
      }`
    );
  }

  return data;
}

async function telegramPoll() {
  if (!TELEGRAM_BOT_TOKEN || telegramStarted) return;

  telegramStarted = true;

  console.log('Starting Telegram link collector...');

  let retryDelay = 5000;

  // Connect to Telegram and remove any existing webhook.
  while (true) {
    try {
      await telegramRequest(
        'deleteWebhook',
        { drop_pending_updates: 'false' },
        15000
      );

      console.log('Telegram webhook cleared successfully');
      break;

    } catch (error) {
      console.error('Telegram startup connection failed:', {
        message: error.message,
        cause: error.cause?.message,
        code: error.cause?.code
      });

      await telegramSleep(retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30000);
    }
  }

  console.log('Telegram link collector started');

  retryDelay = 5000;

  // Keep collecting messages.
  while (true) {
    try {
      const data = await telegramRequest(
        'getUpdates',
        {
          offset: String(telegramOffset),
          timeout: '25'
        },
        40000
      );

      retryDelay = 5000;

      for (const update of data.result || []) {
        telegramOffset = update.update_id + 1;

        const message =
          update.message ||
          update.channel_post ||
          update.edited_message ||
          update.edited_channel_post;

        if (!message) continue;

        const textContent =
          message.text ||
          message.caption ||
          '';

        const links =
          textContent.match(/https?:\/\/[^\s]+/g) || [];

        for (const link of links) {
          const cleanLink = link.replace(/[),.!?]+$/, '');

          try {
            await addMovie(
              textContent || 'Movie link',
              cleanLink,
              'Telegram'
            );

            console.log('Telegram movie link collected');

          } catch (error) {
            console.error('Movie saving error:', error.message);
          }
        }
      }

    } catch (error) {
  console.error('Telegram polling connection error:', {
    message: error.message,
    cause: error.cause?.message,
    code: error.cause?.code
  });

  console.log(
    `Telegram reconnecting in ${retryDelay / 1000} seconds...`
  );

  await telegramSleep(retryDelay);

  retryDelay = Math.min(
    retryDelay * 2,
    30000
  );
    }
  }
}


// SOCKET.IO AUTH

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


// SOCKET CONNECTIONS

io.on('connection', socket => {
  const userId = socket.user.id;

  socket.join(userId);

  if (!onlineUsers.has(userId)) {
    onlineUsers.set(userId, new Set());
  }

  onlineUsers.get(userId).add(socket.id);

  io.emit('user_status', { userId, online: true });

  socket.on('disconnect', () => {
    const connections = onlineUsers.get(userId);

    if (connections) {
      connections.delete(socket.id);

      if (connections.size === 0) {
        onlineUsers.delete(userId);
        io.emit('user_status', { userId, online: false });
      }
    }
  });
});


// FRONTEND

app.use(express.static(path.join(root, 'dist')));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();

  res.sendFile(
    path.join(root, 'dist', 'index.html'),
    error => {
      if (error) res.status(404).send('Telegramx frontend not found');
    }
  );
});


// START SERVER

async function startServer() {
  try {
    console.log('Telegramx: Starting database initialization...');

    await initDatabase();

    console.log('Telegramx: Database initialization completed.');

    // CLEAN UP EXPIRED DELETE-FOR-EVERYONE MESSAGES

    setInterval(async () => {
      try {
        const result = await pool.query(
          `DELETE FROM messages
           WHERE deleted_for_everyone_at IS NOT NULL
             AND delete_undo_until <= NOW()`
        );

        if (result.rowCount > 0) {
          console.log(
            `Telegramx: Permanently deleted ${result.rowCount} expired messages`
          );
        }
      } catch (error) {
        console.error(
          'Message cleanup error:',
          error.message
        );
      }
    }, 2000);


    server.listen(PORT, '0.0.0.0', () => {
      
      console.log(`Telegramx server running on port ${PORT}`);

      if (TELEGRAM_BOT_TOKEN) {
        telegramPoll();
      } else {
        console.log('Telegram bot token is not set');
      }

      if (cloudinaryReady()) {
        console.log('Cloudinary photo upload is configured');
      } else {
        console.log('Cloudinary credentials are missing');
      }
    });
  } catch (error) {
    console.error('Server startup error:', error);
    process.exit(1);
  }
}

startServer();
