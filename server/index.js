import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.json({ limit: '1mb' }));

const DB_PATH = process.env.DB_PATH || path.join(root, 'data.json');
const SECRET = process.env.JWT_SECRET;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!SECRET) console.warn('WARNING: Set JWT_SECRET in your hosting environment.');
let db = { users: [], messages: [], movies: [] };
try { if (fs.existsSync(DB_PATH)) db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); } catch { console.error('Could not read data file; starting with empty data.'); }
function save(){ fs.mkdirSync(path.dirname(DB_PATH), { recursive:true }); fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2)); }
function makeToken(user){ return jwt.sign({ id:user.id }, SECRET || 'local-development-secret-change-me', { expiresIn:'7d' }); }
function auth(req,res,next){ try { const token=(req.headers.authorization||'').replace(/^Bearer\s+/,''); req.user=jwt.verify(token, SECRET || 'local-development-secret-change-me'); next(); } catch { res.status(401).json({error:'Please log in again.'}); } }
function publicUser(u){ return { id:u.id, username:u.username, email:u.email }; }

// Fetch official YouTube oEmbed metadata without an API key.
// Other URLs are kept as links; metadata is only added when supported.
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

async function addMovie(title, url, addedBy='Telegram') {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (!['http:','https:'].includes(parsed.protocol)) return null;
  const normalizedUrl = parsed.href;
  if (db.movies.some(m => m.url === normalizedUrl)) return null;
  const metadata = await getLinkMetadata(normalizedUrl);
  const movie = {
    id: randomUUID(),
    title: metadata.title || String(title || 'Shared movie link').slice(0,180),
    url: normalizedUrl,
    addedBy,
    createdAt: Date.now(),
    ...(metadata.thumbnail ? { thumbnail: metadata.thumbnail } : {}),
    ...(metadata.sourceTitle ? { sourceTitle: metadata.sourceTitle } : {})
  };
  db.movies.push(movie);
  save();
  return movie;
}

app.post('/api/register', async (req,res)=>{
  const { username,email,password }=req.body||{};
  if(!username||!email||!password||password.length<8) return res.status(400).json({error:'Enter a username, email and password of at least 8 characters.'});
  if(db.users.some(u=>u.email.toLowerCase()===email.toLowerCase())) return res.status(409).json({error:'That email is already registered.'});
  const user={id:randomUUID(),username:String(username).slice(0,30),email:String(email).toLowerCase(),password:await bcrypt.hash(password,10)};
  db.users.push(user);save();res.json({token:makeToken(user),user:publicUser(user)});
});
app.post('/api/login', async (req,res)=>{
  const {email,password}=req.body||{}; const user=db.users.find(u=>u.email===String(email||'').toLowerCase());
  if(!user||!await bcrypt.compare(password||'',user.password)) return res.status(401).json({error:'Incorrect email or password.'});
  res.json({token:makeToken(user),user:publicUser(user)});
});
app.get('/api/me',auth,(req,res)=>{const u=db.users.find(x=>x.id===req.user.id);if(!u)return res.status(401).json({error:'Account not found.'});res.json({user:publicUser(u)});});
app.get('/api/users',auth,(req,res)=>res.json({users:db.users.map(publicUser)}));
app.get('/api/messages/:other',auth,(req,res)=>{
  const messages=db.messages.filter(m=>(m.from===req.user.id&&m.to===req.params.other)||(m.to===req.user.id&&m.from===req.params.other)).sort((a,b)=>a.createdAt-b.createdAt);
  res.json({messages});
});
app.post('/api/messages',auth,(req,res)=>{
  const {to,text}=req.body||{}; if(!db.users.some(u=>u.id===to)||!text?.trim())return res.status(400).json({error:'Choose a user and enter a message.'});
  const message={id:randomUUID(),from:req.user.id,to,text:String(text).slice(0,4000),createdAt:Date.now()};
  db.messages.push(message);save();io.to(to).emit('message',message);res.json({message});
});
app.get('/api/movies',auth,(req,res)=>res.json({movies:db.movies.slice().reverse()}));
app.post('/api/movies',auth,async (req,res)=>{
  const {title,url}=req.body||{};
  if(!url) return res.status(400).json({error:'Enter a valid HTTP or HTTPS link.'});
  const movie = await addMovie(title || 'Shared movie link', url, db.users.find(x=>x.id===req.user.id)?.username || 'User');
  if(!movie) return res.status(400).json({error:'Enter a valid, new HTTP or HTTPS link.'});
  res.json({movie});
});
app.get('/api/telegram/status',auth,(req,res)=>res.json({configured:Boolean(TELEGRAM_BOT_TOKEN),message:TELEGRAM_BOT_TOKEN?'Telegram bot collector is configured.':'Add TELEGRAM_BOT_TOKEN in your hosting environment.'}));

// Bot API polling collects links only from chats/channels where this bot can receive updates.
async function telegramPoll() {
  if (!TELEGRAM_BOT_TOKEN) { console.log('Telegram collector disabled: TELEGRAM_BOT_TOKEN is not set.'); return; }
  let offset = 0;
  const endpoint = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;
  console.log('Telegram movie-link collector started.');
  while (true) {
    try {
      const response = await fetch(`${endpoint}/getUpdates?timeout=25&offset=${offset}&allowed_updates=%5B%22message%22%2C%22channel_post%22%5D`, { signal: AbortSignal.timeout(35000) });
      const data = await response.json();
      if (!data.ok) throw new Error(data.description || 'Telegram getUpdates failed');
      for (const update of data.result || []) {
        offset = update.update_id + 1;
        const msg = update.message || update.channel_post;
        const body = msg?.text || msg?.caption || '';
        const urls = body.match(/https?:\/\/[^\s<>]+/gi) || [];
        for (const raw of urls) {
          const url = raw.replace(/[),.!?]+$/, '');
          const title = body.replace(raw, '').trim().slice(0,180) || 'Shared movie link';
          const movie = await addMovie(title, url, msg.chat?.title || msg.chat?.username || 'Telegram');
          if (movie) console.log('Saved Telegram link:', movie.title, 'from', msg.chat?.title || msg.chat?.id);
        }
      }
    } catch (err) {
      console.error('Telegram collector error:', err.message);
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

io.use((socket,next)=>{try{const payload=jwt.verify(socket.handshake.auth?.token,SECRET||'local-development-secret-change-me');socket.userId=payload.id;next()}catch{next(new Error('Unauthorized'))}});
io.on('connection',socket=>socket.join(socket.userId));
app.use(express.static(path.join(root,'dist')));
app.get('*',(req,res)=>res.sendFile(path.join(root,'dist','index.html')));
const port=process.env.PORT||3000;
server.listen(port,'0.0.0.0',()=>{console.log('Telegramx listening on '+port); telegramPoll();});
