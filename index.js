import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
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
if (!SECRET) console.warn('WARNING: Set JWT_SECRET in your hosting environment.');
let db = { users: [], messages: [], movies: [] };
try { if (fs.existsSync(DB_PATH)) db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); } catch { console.error('Could not read data file; starting with empty data.'); }
function save(){ fs.mkdirSync(path.dirname(DB_PATH), { recursive:true }); fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2)); }
function makeToken(user){ return jwt.sign({ id:user.id }, SECRET || 'local-development-secret-change-me', { expiresIn:'7d' }); }
function auth(req,res,next){ try { const token=(req.headers.authorization||'').replace(/^Bearer\s+/,''); req.user=jwt.verify(token, SECRET || 'local-development-secret-change-me'); next(); } catch { res.status(401).json({error:'Please log in again.'}); } }
function publicUser(u){ return { id:u.id, username:u.username, email:u.email }; }

app.post('/api/register', async (req,res)=>{
  const { username,email,password }=req.body||{};
  if(!username||!email||!password||password.length<8) return res.status(400).json({error:'Enter a username, email and password of at least 8 characters.'});
  if(db.users.some(u=>u.email.toLowerCase()===email.toLowerCase())) return res.status(409).json({error:'That email is already registered.'});
  const user={id:crypto.randomUUID(),username:String(username).slice(0,30),email:String(email).toLowerCase(),password:await bcrypt.hash(password,10)};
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
  const message={id:crypto.randomUUID(),from:req.user.id,to,text:String(text).slice(0,4000),createdAt:Date.now()};
  db.messages.push(message);save();io.to(to).emit('message',message);res.json({message});
});
app.get('/api/movies',auth,(req,res)=>res.json({movies:db.movies.slice().reverse()}));
app.post('/api/movies',auth,(req,res)=>{
  const {title,url}=req.body||{};let parsed;try{parsed=new URL(url)}catch{return res.status(400).json({error:'Enter a valid web link.'})}
  if(!['http:','https:'].includes(parsed.protocol)||!title?.trim())return res.status(400).json({error:'Enter a title and a valid HTTP or HTTPS link.'});
  const u=db.users.find(x=>x.id===req.user.id);const movie={id:crypto.randomUUID(),title:String(title).slice(0,120),url:parsed.href,addedBy:u.username,createdAt:Date.now()};
  db.movies.push(movie);save();res.json({movie});
});
io.use((socket,next)=>{try{const payload=jwt.verify(socket.handshake.auth?.token,SECRET||'local-development-secret-change-me');socket.userId=payload.id;next()}catch{next(new Error('Unauthorized'))}});
io.on('connection',socket=>socket.join(socket.userId));
app.use(express.static(path.join(root,'dist')));
app.get('*',(req,res)=>res.sendFile(path.join(root,'dist','index.html')));
const port=process.env.PORT||3000;
server.listen(port,'0.0.0.0',()=>console.log('Telegramx listening on '+port));
