import React, { useEffect, useState, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';
import './style.css';

const API = '';

function App() {  
  const isAdminPage = window.location.pathname === '/admin';
const isAdminDashboard = window.location.pathname === '/admin/dashboard';

  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminError, setAdminError] = useState('');
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminVerified, setAdminVerified] = useState(false);
  const [adminUserEmail, setAdminUserEmail] = useState('');
  const [adminChecking, setAdminChecking] = useState(true);
  const [token, setToken] = useState(
    localStorage.getItem('tx_token') || ''
  );

  const [me, setMe] = useState(null);
  const [users, setUsers] = useState([]);
  const [selected, setSelected] = useState(null);
  const [messages, setMessages] = useState([]); 
  const [deleteTarget, setDeleteTarget] = useState(null); 
  const [deleteScope, setDeleteScope] = useState('me');
  const [currentTime, setCurrentTime] = useState(Date.now());
  const [text, setText] = useState('');
  const [tab, setTab] = useState('Home');

  const [movies, setMovies] = useState([]);
  const [movieUrl, setMovieUrl] = useState('');
  const [movieTitle, setMovieTitle] = useState('');

  const [authMode, setAuthMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');

  const [error, setError] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [sending, setSending] = useState(false);
    
  async function handleAdminLogin(e) {
    e.preventDefault();
    setAdminError('');
    setAdminLoading(true);

    try {
      const response = await fetch(`${API}/api/admin/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          email: adminEmail,
          password: adminPassword
        })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Admin login failed');
      }

      sessionStorage.setItem('tx_admin_token', data.token);
      window.location.href = '/admin/dashboard';

    } catch (err) {
      setAdminError(err.message);
    } finally {
      setAdminLoading(false);
    }
  }

  if (isAdminPage) {
    return (
      <main className="admin-login-page">
        <form className="admin-login-card" onSubmit={handleAdminLogin}>
          <h1>TELEGRAMX</h1>
          <p>ADMIN CONTROL PANEL</p>

          <input
            type="email"
            placeholder="Admin email"
            value={adminEmail}
            onChange={e => setAdminEmail(e.target.value)}
            required
          />

          <input
            type="password"
            placeholder="Admin password"
            value={adminPassword}
            onChange={e => setAdminPassword(e.target.value)}
            required
          />

          {adminError && (
            <p className="admin-error">{adminError}</p>
          )}

          <button type="submit" disabled={adminLoading}>
            {adminLoading ? 'Checking...' : 'ADMIN LOGIN'}
          </button>
        </form>
      </main>
    );
  }
  
  useEffect(() => {
  if (!isAdminDashboard) {
    setAdminChecking(false);
    return;
  }

  async function verifyAdmin() {
    const adminToken = sessionStorage.getItem('tx_admin_token');

    if (!adminToken) {
      window.location.replace('/admin');
      return;
    }

    try {
      const response = await fetch(`${API}/api/admin/me`, {
        headers: {
          Authorization: `Bearer ${adminToken}`
        }
      });

      const data = await response.json();

      if (!response.ok || !data.authenticated) {
        throw new Error('Admin session invalid');
      }

      setAdminUserEmail(data.email);
      setAdminVerified(true);
    } catch {
      sessionStorage.removeItem('tx_admin_token');
      window.location.replace('/admin');
    } finally {
      setAdminChecking(false);
    }
  }

  verifyAdmin();
}, [isAdminDashboard]);
  
// PHOTO AND VIDEO UPLOAD

const [mediaFile, setMediaFile] = useState(null);
  
// VOICE MESSAGE
const [isRecording, setIsRecording] = useState(false);
const [voiceBlob, setVoiceBlob] = useState(null);
const [voicePreviewUrl, setVoicePreviewUrl] = useState('');
const mediaRecorderRef = useRef(null);
const audioChunksRef = useRef([]);
const mediaInputRef = useRef(null);
  const messagesEndRef = useRef(null);
  const selectedRef = useRef(null);

  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  // API REQUEST HELPER

  async function request(path, options = {}) {
    const res = await fetch(API + path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token
          ? { Authorization: 'Bearer ' + token }
          : {}),
        ...(options.headers || {})
      }
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(data.error || 'Request failed');
    }

    return data;
  }

  // LOAD APPLICATION

  async function loadApp() {
    try {
      const data = await request('/api/me');
      setMe(data.user);

      const [u, m] = await Promise.all([
        request('/api/users'),
        request('/api/movies')
      ]);

      setUsers(u.users || []);
      setMovies(m.movies || []);
    } catch (e) {
      localStorage.removeItem('tx_token');
      setToken('');
      setMe(null);
    }
  }

  useEffect(() => {
    if (token) {
      loadApp();
    }
  }, [token]);
  
  // VOICE MESSAGE PREVIEW

  useEffect(() => {
    if (!voiceBlob) {
      setVoicePreviewUrl('');
      return;
    }

    const url = URL.createObjectURL(voiceBlob);
    setVoicePreviewUrl(url);

    return () => URL.revokeObjectURL(url);
  }, [voiceBlob]);
  // REFRESH MOVIES

  useEffect(() => {
    if (!token || tab !== 'Movies') return;

    const timer = setInterval(async () => {
      try {
        const d = await request('/api/movies');
        setMovies(d.movies || []);
      } catch {}
    }, 10000);

    return () => clearInterval(timer);
  }, [token, tab]);

  // MARK CONVERSATION AS READ

  async function markConversationRead(userId) {
    try {
      const d = await request(
        '/api/messages/' + encodeURIComponent(userId) + '/read',
        { method: 'POST' }
      );

      const readIds = new Set(
        (d.messageIds || []).map(String)
      );

      if (readIds.size) {
        setMessages(old =>
          old.map(m =>
            readIds.has(String(m.id))
              ? { ...m, readAt: new Date().toISOString() }
              : m
          )
        );
      }
    } catch (e) {
      console.error('Read receipt error:', e.message);
    }
  }

  // REAL-TIME SOCKET CONNECTION

  useEffect(() => {
    if (!token || !me?.id) return;

    const socket = io({
      auth: { token }
    });

    // Incoming messages

    socket.on('new_message', msg => {
      const current = selectedRef.current;

      if (!current) return;

      const senderId = String(
        msg.senderId ?? msg.sender_id
      );

      const receiverId = String(
        msg.receiverId ?? msg.receiver_id
      );

      if (
        senderId === String(current.id) &&
        receiverId === String(me.id)
      ) {
        setMessages(old => {
          if (old.some(m => String(m.id) === String(msg.id))) {
            return old;
          }

          return [...old, msg];
        });

        // Automatically mark incoming messages as read.
        markConversationRead(current.id);
      }
    });

    // Edited messages

    socket.on('message_updated', data => {
      const updated = data.message;

      if (!updated) return;

      setMessages(old =>
        old.map(m =>
          String(m.id) === String(updated.id)
            ? { ...m, ...updated }
            : m
        )
      );
    });

    
    // Deleted messages
    

socket.on('message_deleted', data => {
  setMessages(old =>
    old.map(m =>
      String(m.id) === String(data.messageId)
        ? {
            ...m,
            originalText: m.originalText ?? m.text,
            text: 'This message was deleted',
            deletedAt: data.deletedAt,
            undoUntil: data.undoUntil,
            deletionScope: data.scope
          }
        : m
    )
  );
});

socket.on('message_restored', data => {
  setMessages(old =>
    old.map(m => {
      if (String(m.id) !== String(data.messageId)) {
        return m;
      }

      const restored = { ...m };

      restored.text =
        restored.originalText ?? restored.text;

      delete restored.originalText;
      delete restored.deletedAt;
      delete restored.deleted_at;
      delete restored.undoUntil;
      delete restored.deletionScope;

      return restored;
    })
  );
});


    // Updated reactions

    socket.on('message_reaction', data => {
      setMessages(old =>
        old.map(m =>
          String(m.id) === String(data.messageId)
            ? { ...m, reactions: data.reactions || [] }
            : m
        )
      );
    });

    // Read receipts

    socket.on('messages_read', data => {
      const readIds = new Set(
        (data.messageIds || []).map(String)
      );

      setMessages(old =>
        old.map(m =>
          readIds.has(String(m.id))
            ? { ...m, readAt: new Date().toISOString() }
            : m
        )
      );
    });

    // Online and offline status

    socket.on('user_status', status => {
      setUsers(old =>
        old.map(user =>
          String(user.id) === String(status.userId)
            ? { ...user, online: status.online }
            : user
        )
      );

      setSelected(old =>
        old && String(old.id) === String(status.userId)
          ? { ...old, online: status.online }
          : old
      );
    });

    return () => {
      socket.disconnect();
    };
  }, [token, me?.id]);

  // AUTO SCROLL

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'end'
    });
  }, [messages]);
  
// DELETE UNDO COUNTDOWN

useEffect(() => {
  const hasPendingUndo = messages.some(
    m =>
      m.undoUntil &&
      new Date(m.undoUntil).getTime() > currentTime
  );

  if (!hasPendingUndo) return;

  const timer = setInterval(() => {
  const now = Date.now();

  setCurrentTime(now);

  setMessages(old =>
    old.filter(m =>
      !m.undoUntil ||
      new Date(m.undoUntil).getTime() > now
    )
  );
}, 250);

  return () => clearInterval(timer);
}, [messages, currentTime]);
  
  // LOGIN AND REGISTRATION

  async function authenticate(e) {
    e.preventDefault();
    setError('');

    try {
      const data = await request('/api/' + authMode, {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          username
        })
      });

      localStorage.setItem('tx_token', data.token);
      setToken(data.token);
    } catch (e) {
      setError(e.message);
    }
  }

  // OPEN CHAT

  async function openChat(user) {
    setSelected(user);
    selectedRef.current = user;

    setReplyTo(null);
    setMessages([]);
    setError('');

    try {
      const d = await request(
        '/api/messages/' + encodeURIComponent(user.id)
      );

      if (
        String(selectedRef.current?.id) !== String(user.id)
      ) {
        return;
      }

      setMessages(d.messages || []);

      await markConversationRead(user.id);
    } catch (e) {
      setError(e.message);
    }
  }

  // SEND MESSAGE

  async function sendMessage(e) {
    e.preventDefault();

    if (!text.trim() || !selected || sending) return;

    const originalText = text.trim();

    const messageText = replyTo
      ? '↪ ' + replyTo.text + '\n' + originalText
      : originalText;

    setSending(true);

    try {
      const d = await request('/api/messages', {
        method: 'POST',
        body: JSON.stringify({
          receiverId: selected.id,
          text: messageText
        })
      });

      setMessages(old => {
        if (
          old.some(m =>
            String(m.id) === String(d.message.id)
          )
        ) {
          return old;
        }

        return [...old, d.message];
      });

      setText('');
      setReplyTo(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setSending(false);
    }
  }

// SEND PHOTO OR VIDEO

async function sendMedia() {
  if (!mediaFile || !selected || sending) return;

  const file = mediaFile;
  const isPhoto = file.type.startsWith('image/');

  const allowedTypes = isPhoto
    ? ['image/jpeg', 'image/png', 'image/webp']
    : ['video/mp4', 'video/quicktime', 'video/webm'];

  if (!allowedTypes.includes(file.type)) {
    setError('Choose JPG, PNG, WEBP, MP4, MOV or WEBM.');
    return;
  }

  const maxSize = isPhoto
    ? 8 * 1024 * 1024
    : 50 * 1024 * 1024;

  if (file.size > maxSize) {
    setError(
      isPhoto
        ? 'Photo must be smaller than 8 MB.'
        : 'Video must be smaller than 50 MB.'
    );
    return;
  }

  setSending(true);
  setError('');

  try {
    const dataUri = await new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(
        new Error('Could not read the selected file')
      );

      reader.readAsDataURL(file);
    });

    const d = await request(
      isPhoto ? '/api/photos' : '/api/videos',
      {
        method: 'POST',
        body: JSON.stringify(
          isPhoto
            ? {
                receiverId: selected.id,
                imageData: dataUri,
                mode: 'keep'
              }
            : {
                receiverId: selected.id,
                videoData: dataUri
              }
        )
      }
    );

    setMessages(old => {
      if (
        old.some(m =>
          String(m.id) === String(d.message.id)
        )
      ) {
        return old;
      }

      return [...old, d.message];
    });

    setMediaFile(null);

  } catch (e) {
    setError(e.message);
  } finally {
    setSending(false);
  }
}

// SEND VOICE MESSAGE

async function sendVoiceMessage() {
  if (!voiceBlob || !selected || sending) return;

  setSending(true);
  setError('');

  try {
    const voiceData = await new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(
        new Error('Could not read voice recording')
      );

      reader.readAsDataURL(voiceBlob);
    });

        const uploadData = voiceData.replace(
      ';codecs=opus;base64,',
      ';base64,'
    );

    const d = await request('/api/voice', {
      method: 'POST',
      body: JSON.stringify({
        receiverId: selected.id,
        voiceData: uploadData
      })
    });

    setMessages(old => {
      if (old.some(m => String(m.id) === String(d.message.id))) {
        return old;
      }

      return [...old, d.message];
    });

    setVoiceBlob(null);

  } catch (e) {
    setError(e.message);
  } finally {
    setSending(false);
  }
}

// START VOICE RECORDING
async function startVoiceRecording() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true
    });

    const recorder = new MediaRecorder(stream);

    mediaRecorderRef.current = recorder;
    audioChunksRef.current = [];

    recorder.ondataavailable = event => {
      if (event.data.size > 0) {
        audioChunksRef.current.push(event.data);
      }
    };

    recorder.onstop = () => {
      const audioBlob = new Blob(
        audioChunksRef.current,
        { type: recorder.mimeType || 'audio/webm' }
      );

      setVoiceBlob(audioBlob);
      stream.getTracks().forEach(track => track.stop());
    };

    recorder.start();
    setIsRecording(true);

  } catch (error) {
    console.error('Voice recording error:', error);
    setError('Microphone access failed. Please allow microphone permission.');
  }
}

// STOP VOICE RECORDING
function stopVoiceRecording() {
  if (mediaRecorderRef.current?.state === 'recording') {
    mediaRecorderRef.current.stop();
    setIsRecording(false);
  }
}

  // EDIT MESSAGE

  async function editMessage(message) {
    if (message.deletedAt || message.deleted_at) return;

    const newText = window.prompt(
      'Edit your message:',
      message.text
    );

    if (newText === null) return;

    if (!newText.trim()) {
      setError('Message cannot be empty.');
      return;
    }

    try {
      const d = await request(
        '/api/messages/' + encodeURIComponent(message.id),
        {
          method: 'PATCH',
          body: JSON.stringify({
            text: newText.trim()
          })
        }
      );

      setMessages(old =>
        old.map(m =>
          String(m.id) === String(message.id)
            ? { ...m, ...d.message }
            : m
        )
      );
    } catch (e) {
      setError(e.message);
    }
  }

  
  // DELETE MESSAGE

  async function deleteMessage(message, scope) {
    if (message.deletedAt || message.deleted_at) return;

    try {
      const result = await request(
        '/api/messages/' + encodeURIComponent(message.id),
        {
          method: 'DELETE',
          body: JSON.stringify({ scope })
        }
      );

      setMessages(old =>
        old.map(m =>
          String(m.id) === String(message.id)
            ? {
                ...m,
                originalText: m.originalText ?? m.text,
                text: 'This message was deleted',
                deletedAt: new Date().toISOString(),
                undoUntil: result.undoUntil,
                deletionScope: scope
              }
            : m
        )
      );

    } catch (e) {
      setError(e.message);
    }
  }

  
async function undoDeleteMessage(message) {
  try {
    await request(
      '/api/messages/' +
        encodeURIComponent(message.id) +
        '/undo-delete',
      {
        method: 'POST',
        body: JSON.stringify({
          scope: message.deletionScope
        })
      }
    );

    setMessages(old =>
      old.map(m => {
        if (String(m.id) !== String(message.id)) {
          return m;
        }

        const restored = { ...m };

        restored.text =
          restored.originalText ?? restored.text;

        delete restored.originalText;
        delete restored.deletedAt;
        delete restored.deleted_at;
        delete restored.undoUntil;
        delete restored.deletionScope;

        return restored;
      })
    );

  } catch (e) {
    setError(e.message);
  }
}



  // PERSISTENT MESSAGE REACTIONS

  async function addReaction(message, emoji) {
    if (message.deletedAt || message.deleted_at) return;

    try {
      const d = await request(
        '/api/messages/' +
        encodeURIComponent(message.id) +
        '/reaction',
        {
          method: 'POST',
          body: JSON.stringify({ emoji })
        }
      );

      setMessages(old =>
        old.map(m =>
          String(m.id) === String(message.id)
            ? { ...m, reactions: d.reactions || [] }
            : m
        )
      );
    } catch (e) {
      setError(e.message);
    }
  }

  // COPY MESSAGE

  async function copyMessage(message) {
    try {
      await navigator.clipboard.writeText(
        message.text || ''
      );
    } catch {
      setError('Could not copy this message.');
    }
  }

  // MESSAGE HELPERS

  function messageIsMine(m) {
    return (
      String(m.senderId ?? m.sender_id ?? m.from) ===
      String(me?.id)
    );
  }

  function isDeleted(m) {
    return Boolean(m.deletedAt || m.deleted_at);
  }

  function isRead(m) {
    return Boolean(m.readAt || m.read_at);
  }

  function messageTime(m) {
    const date = m.createdAt || m.created_at;

    if (!date) return '';

    return new Date(date).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function messageReactions(m) {
    return Array.isArray(m.reactions)
      ? m.reactions
      : [];
  }

  // ADD MOVIE

  async function addMovie(e) {
    e.preventDefault();

    try {
      const d = await request('/api/movies', {
        method: 'POST',
        body: JSON.stringify({
          title: movieTitle,
          url: movieUrl
        })
      });

      setMovies(old => [d.movie, ...old]);

      setMovieTitle('');
      setMovieUrl('');
    } catch (e) {
      setError(e.message);
    }
  }

  // LOGOUT

  function logout() {
    localStorage.removeItem('tx_token');

    setToken('');
    setMe(null);
    setSelected(null);
    selectedRef.current = null;
    setMessages([]);
    setUsers([]);
    setMovies([]);
    setReplyTo(null);
  }

  // AUTH SCREEN

  if (!token || !me) {
    return (
      <main className="auth">
        <div className="brand">✦ Telegramx</div>

        <p className="muted">
          Messages, people and shared movie links.
        </p>

        <form onSubmit={authenticate} className="panel">
          <h2>
            {authMode === 'login'
              ? 'Welcome back'
              : 'Create your account'}
          </h2>

          {authMode === 'register' && (
            <input
              placeholder="Username"
              value={username}
              onChange={e => setUsername(e.target.value)}
              required
            />
          )}

          <input
            type="email"
            placeholder="Email address"
            value={email}
            onChange={e => setEmail(e.target.value)}
            required
          />

          <input
            type="password"
            placeholder="Password (at least 8 characters)"
            value={password}
            onChange={e => setPassword(e.target.value)}
            required
            minLength="8"
          />

          {error && <p className="error">{error}</p>}

          <button type="submit">
            {authMode === 'login'
              ? 'Log in'
              : 'Create account'}
          </button>

          <p
            className="switch"
            onClick={() => {
              setError('');
              setAuthMode(
                authMode === 'login'
                  ? 'register'
                  : 'login'
              );
            }}
          >
            {authMode === 'login'
              ? 'New here? Create an account'
              : 'Already registered? Log in'}
          </p>
        </form>
      </main>
    );
  }
  
// TELEGRAMX ADMIN DASHBOARD

if (isAdminDashboard) {
  if (adminChecking) {
    return (
      <main className="admin-login-page">
        <h2>Verifying admin access...</h2>
      </main>
    );
  }

  if (!adminVerified) {
    return null;
  }

  return (
    <main className="admin-dashboard">
      <header className="admin-dashboard-header">
        <div>
          <h1>TELEGRAMX ADMIN</h1>
          <p>Welcome, {adminUserEmail}</p>
        </div>

        <button
          onClick={() => {
            sessionStorage.removeItem('tx_admin_token');
            window.location.replace('/admin');
          }}
        >
          Admin Log out
        </button>
      </header>

      <section className="admin-dashboard-content">
        <h2>Admin Control Center</h2>
        <p>Manage your Telegramx platform.</p>

        <div className="admin-module-grid">
          <div className="admin-module">
            <h3>Anime Management</h3>
            <p>Manage your authorized anime collection.</p>
          </div>

          <div className="admin-module">
            <h3>Movies Management</h3>
            <p>Manage your authorized movie collection.</p>
          </div>

          <div className="admin-module">
            <h3>Website Management</h3>
            <p>Manage website-wide settings.</p>
          </div>

          <div className="admin-module">
            <h3>Premium Management</h3>
            <p>Manage premium plans and benefits.</p>
          </div>

          <div className="admin-module">
            <h3>Advertisement Management</h3>
            <p>Control advertisement settings and placements.</p>
          </div>

          <div className="admin-module">
            <h3>AI Assistant Management</h3>
            <p>Manage AI appearance and voice options.</p>
          </div>
        </div>
      </section>
    </main>
  );
          }
  
  // MAIN APPLICATION

  return (
    <div className="app instagram-app">

      <header className="main-header">
        <div>
          <b>✦ Telegramx</b>
          <small>{me.username} · online</small>
        </div>

        <button className="ghost" onClick={logout}>
          Log out
        </button>
      </header>

      <nav>
  {['Home', 'Chats', 'Contacts', 'Settings'].map(t => (
    <button
      className={tab === t ? 'active' : ''}
      onClick={() => {
        setTab(t);
        setSelected(null);
        selectedRef.current = null;
        setReplyTo(null);
      }}
      key={t}
    >
      {t}
    </button>
  ))}
</nav>

      {error && (
        <div
          className="notice"
          onClick={() => setError('')}
        >
          {error} ×
        </div>
      )}
      
{/* WHATSAPP STYLE DELETE DIALOG */}

{deleteTarget && (
  <div
    className="delete-overlay"
    onClick={() => setDeleteTarget(null)}
  >
    <div
      className="delete-dialog"
      onClick={e => e.stopPropagation()}
    >
      <h3>Delete message?</h3>

      <p>
        Are you sure you want to delete this message?
      </p>

      <label className="delete-option">
        <input
          type="radio"
          name="deleteScope"
          value="me"
          checked={deleteScope === 'me'}
          onChange={() => setDeleteScope('me')}
        />
        <span>Delete for me</span>
      </label>

      {messageIsMine(deleteTarget) && (
        <label className="delete-option">
          <input
            type="radio"
            name="deleteScope"
            value="everyone"
            checked={deleteScope === 'everyone'}
            onChange={() => setDeleteScope('everyone')}
          />
          <span>Delete for everyone</span>
        </label>
      )}

      <div className="delete-dialog-actions">
        <button
          type="button"
          className="delete-cancel"
          onClick={() => setDeleteTarget(null)}
        >
          CANCEL
        </button>

        <button
          type="button"
          className="delete-confirm"
          onClick={async () => {
            const message = deleteTarget;
            const scope = deleteScope;

            setDeleteTarget(null);
            await deleteMessage(message, scope);
          }}
        >
          DELETE
        </button>
      </div>
    </div>
  </div>
)}
      {/* CHATS */}

      {tab === 'Chats' && (
        <section className="chat-layout">

          {/* INBOX */}

          <aside
            className={`inbox-panel ${
              selected ? 'inbox-hidden' : ''
            }`}
          >
            <div className="inbox-heading">
              <h2>{me.username}</h2>
              <span>✎</span>
            </div>

            <h3>MESSAGES</h3>

            {users.length === 0 && (
              <p className="empty">No contacts yet.</p>
            )}

            {users.map(u => (
              <button
                className={`chat-user ${
                  selected?.id === u.id ? 'chosen' : ''
                }`}
                key={u.id}
                onClick={() => openChat(u)}
              >
                <span
                  className={`avatar ${
                    u.online ? 'is-online' : ''
                  }`}
                >
                  {u.profilePhoto ? (
                    <img
                      src={u.profilePhoto}
                      alt={u.username}
                    />
                  ) : (
                    u.username[0]?.toUpperCase()
                  )}

                  {u.online && (
                    <i className="online-dot"></i>
                  )}
                </span>

                <span className="chat-user-info">
                  <b>{u.username}</b>
                  <small>
                    {u.online ? 'Active now' : 'Tap to chat'}
                  </small>
                </span>
              </button>
            ))}
          </aside>

          {/* CONVERSATION */}

          <section
            className={`conversation-panel ${
              selected ? 'conversation-open' : ''
            }`}
          >

            {selected ? (
              <>

                <div className="conversation-header">

                  <button
                    className="back-button"
                    onClick={() => {
                      setSelected(null);
                      selectedRef.current = null;
                      setReplyTo(null);
                    }}
                  >
                    ‹
                  </button>

                  <span className="avatar">
                    {selected.profilePhoto ? (
                      <img
                        src={selected.profilePhoto}
                        alt={selected.username}
                      />
                    ) : (
                      selected.username[0]?.toUpperCase()
                    )}

                    {selected.online && (
                      <i className="online-dot"></i>
                    )}
                  </span>

                  <div className="conversation-user">
                    <b>{selected.username}</b>
                    <small>
                      {selected.online
                        ? '● Active now'
                        : 'Offline'}
                    </small>
                  </div>

                  <div className="header-actions">
                    <button
                      className="icon-button"
                      title="Voice call coming soon"
                      disabled
                    >
                      ☎
                    </button>

                    <button
                      className="icon-button"
                      title="Video call coming soon"
                      disabled
                    >
                      ▣
                    </button>
                  </div>
                </div>

                {/* MESSAGE HISTORY */}

                <div className="messages">

                  {messages.length === 0 && (
                    <div className="empty-chat">
                      <span className="avatar large-avatar">
                        {selected.username[0]?.toUpperCase()}
                      </span>

                      <h3>{selected.username}</h3>

                      <p>
                        Start a conversation on Telegramx.
                      </p>
                    </div>
                  )}

                  {messages.map((m, index) => {
                    const mine = messageIsMine(m);
                    const deleted = isDeleted(m);
                    const id = m.id ?? index;
                    const reactionsForMessage =
                      messageReactions(m);

                    const myReaction =
                      reactionsForMessage.find(
                        r => String(r.userId ?? r.user_id) ===
                          String(me.id)
                      );

                    return (
                      <div
                        className={`message-row ${
                          mine
                            ? 'message-right'
                            : 'message-left'
                        }`}
                        key={id}
                      >

                        {!mine && (
                          <span className="message-avatar">
                            {selected.username[0]?.toUpperCase()}
                          </span>
                        )}

                        <div className="message-content">

                          <div
                            className={`bubble ${
                              mine ? 'mine' : 'theirs'
                            }`}
                          >

                            
      {deleted ? (
  <div className="bubble-text">
    This message was deleted

    {m.undoUntil &&
  currentTime < new Date(m.undoUntil).getTime() &&
  (
    m.deletionScope === 'me' ||
    (m.deletionScope === 'everyone' && mine)
  ) && (
        <button
          onClick={() => undoDeleteMessage(m)}
          style={{
            display: 'block',
            marginTop: '8px',
            color: '#8b83ff',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            fontWeight: 'bold'
          }}
        >
          ↶ Undo ({Math.ceil(
            (new Date(m.undoUntil).getTime() - currentTime) / 1000
          )}s)
        </button>
      )}
  </div>
) : (
       <>
      {(m.messageType || m.message_type) === 'photo' && (
      m.mediaUrl || m.media_url ? (
        <img
          src={m.mediaUrl || m.media_url}
          alt="Shared photo"
          style={{
            display: 'block',
            maxWidth: '100%',
            width: '280px',
            maxHeight: '350px',
            objectFit: 'contain',
            borderRadius: '12px',
            marginBottom: '8px'
          }}
        />
      ) : (
        <div className="bubble-text">
          📷 Photo unavailable
        </div>
      )
    )}

    {(m.messageType || m.message_type) === 'video' && (
      m.mediaUrl || m.media_url ? (
        <video
          src={m.mediaUrl || m.media_url}
          controls
          playsInline
          preload="metadata"
          style={{
            display: 'block',
            maxWidth: '100%',
            width: '280px',
            maxHeight: '350px',
            borderRadius: '12px',
            marginBottom: '8px'
          }}
        />
      ) : (
        <div className="bubble-text">
          🎥 Video unavailable
        </div>
      )
    
    )}

    {(m.messageType || m.message_type) === 'voice' && (
      m.mediaUrl || m.media_url ? (
        <div className="voice-message">
          <audio
            src={m.mediaUrl || m.media_url}
            controls
            preload="metadata"
            style={{
              display: 'block',
              maxWidth: '100%',
              width: '250px',
              marginBottom: '8px'
            }}
          />
          <small>🎙️ Voice message</small>
        </div>
      ) : (
        <div className="bubble-text">
          🎙️ Voice message unavailable
        </div>
      )
    )}

    {!(m.messageType || m.message_type) ||
      (m.messageType || m.message_type) === 'text' ? (

        <div className="bubble-text">
          {m.text}
        </div>
       ) : null}
    </>
  )}


                            <div className="bubble-footer">
                              <small>
                                {messageTime(m)}
                              </small>

                              {mine && !deleted && (
                                <small className="read-status">
                                  {isRead(m)
                                    ? 'Seen'
                                    : 'Sent'}
                                </small>
                              )}

                              {m.editedAt && (
                                <small>Edited</small>
                              )}
                            </div>
                          </div>

                          
                          
            {/* MESSAGE ACTIONS */}

               {!deleted && (
                <div className="message-tools">

              <button
             onClick={() => setReplyTo(m)}
            title="Reply"
           >
           ↩
           </button>

    <button
      onClick={() => addReaction(m, '❤️')}
      title="React with heart"
      className={
        myReaction?.emoji === '❤️'
          ? 'reaction-selected'
          : ''
      }
    >
      ❤️
    </button>

    <button
      onClick={() => addReaction(m, '😂')}
      title="React with laugh"
      className={
        myReaction?.emoji === '😂'
          ? 'reaction-selected'
          : ''
      }
    >
      😂
    </button>

    <button
      onClick={() => copyMessage(m)}
      title="Copy message"
    >
      ⧉
    </button>

    {mine && (
      <>
        <button
          onClick={() => editMessage(m)}
          title="Edit message"
        >
          ✎
        </button>

        <button
          onClick={() => {
            setDeleteTarget(m);
            setDeleteScope('me');
          }}
          title="Delete message"
        >
          🗑
        </button>
      </>
    )}

    {!mine && (
      <button
        onClick={() => {
          setDeleteTarget(m);
          setDeleteScope('me');
        }}
        title="Delete for me"
      >
        🗑
      </button>
    )}

  </div>
)}


                              

                          {/* SAVED REACTIONS */}

                          {reactionsForMessage.length > 0 && (
                            <div className="reaction-display">
                              {reactionsForMessage.map(
                                (r, i) => (
                                  <span key={i}>
                                    {r.emoji}
                                  </span>
                                )
                              )}
                            </div>
                          )}

                        </div>
                      </div>
                    );
                  })}

                  <div ref={messagesEndRef} />

                </div>

                {/* REPLY PREVIEW */}

                {replyTo && (
                  <div className="reply-preview">
                    <div>
                      <b>Replying to message</b>
                      <small>{replyTo.text}</small>
                    </div>

                    <button
                      type="button"
                      onClick={() => setReplyTo(null)}
                    >
                      ×
                    </button>
                  </div>
                )}

                

{/* MESSAGE COMPOSER */}

<form
  onSubmit={e => {
    if (mediaFile) {
      e.preventDefault();
      sendMedia();
    } else {
      sendMessage(e);
    }
  }}
  className="composer"
>
  <input
    ref={mediaInputRef}
    type="file"
    accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm"
    hidden
    onChange={e => {
      setMediaFile(e.target.files?.[0] || null);
    }}
  />

  <input
    className="composer-input"
    value={text}
    onChange={e => setText(e.target.value)}
    placeholder="Type your message..."
    autoComplete="off"
  />

  {mediaFile && (
    <div className="composer-hint">
      {mediaFile.name}
      <button
        type="button"
        onClick={() => {
          setMediaFile(null);
          mediaInputRef.current.value = '';
        }}
      >
        ✕
      </button>
    </div>
  )}

  {voicePreviewUrl && (
    <div className="voice-preview">
      <audio src={voicePreviewUrl} controls />
      <button
        type="button"
        onClick={() => setVoiceBlob(null)}
      >
        ✕
      </button>
      <button
        type="button"
        onClick={sendVoiceMessage}
        disabled={sending}
      >
        {sending ? 'Sending...' : 'Send Voice'}
      </button>
    </div>
  )}

  <div className="composer-toolbar">

    {/* ATTACH PHOTO OR VIDEO */}
    <button
      type="button"
      className="composer-icon"
      title="Attach photo or video"
      onClick={() => {
        mediaInputRef.current.accept =
          'image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm';
        mediaInputRef.current.click();
      }}
    >
      +
    </button>

    {/* VOICE RECORDING */}
    <button
      type="button"
      className={`composer-icon ${isRecording ? 'recording' : ''}`}
      onClick={
        isRecording
          ? stopVoiceRecording
          : startVoiceRecording
      }
      title={isRecording ? 'Stop recording' : 'Record voice'}
    >
      {isRecording ? '■' : '♩'}
    </button>

    {/* EMOJI */}
    <button
      type="button"
      className="composer-icon"
      title="Add emoji"
      onClick={() => setText(old => old + '🙂')}
    >
      ☺
    </button>

    {/* STICKERS - FUTURE FEATURE */}
    <button
      type="button"
      className="composer-icon composer-coming-soon"
      title="Stickers coming soon"
      disabled
    >
      ▢
    </button>

    {/* SPARKLES */}
    <button
      type="button"
      className="composer-icon"
      title="Add sparkle"
      onClick={() => setText(old => old + ' ✨')}
    >
      ✧
    </button>

    {/* SEND */}
    <button
      type="submit"
      className="composer-send"
      disabled={sending || (!text.trim() && !mediaFile)}
      title="Send message"
    >
      {sending ? '…' : '➤'}
    </button>

  </div>
</form>


              </>
            ) : (

              <div className="empty-inbox">
                <div className="send-icon">➤</div>
                <h2>Your messages</h2>
                <p>Select a person to start chatting.</p>
              </div>

            )}

          </section>
        </section>
      )}
    
{/* TELEGRAMX HOME */}

{tab === 'Home' && (
  <section className="home-page">

    <div className="home-welcome">
      <h1>Welcome to Telegramx</h1>
      <p>Your world of Anime and Movies.</p>
    </div>

    <div className="home-feature-grid">

      <button
        className="home-feature anime-feature"
        onClick={() => setTab('Anime')}
      >
        <div className="home-feature-content">
          <span className="home-feature-label">EXPLORE</span>
          <h2>ANIME</h2>
          <p>Discover your favourite anime.</p>
          <span className="home-feature-arrow">Explore →</span>
        </div>
      </button>

      <button
        className="home-feature movies-feature"
        onClick={() => setTab('Movies')}
      >
        <div className="home-feature-content">
          <span className="home-feature-label">DISCOVER</span>
          <h2>MOVIES</h2>
          <p>Explore movies from around the world.</p>
          <span className="home-feature-arrow">Explore →</span>
        </div>
      </button>

    </div>

  </section>
)}


{/* ANIME PAGE */}

{tab === 'Anime' && (
  <section className="panel page anime-page">

    <div className="catalogue-heading">
      <div>
        <span className="catalogue-label">
          TELEGRAMX ANIME
        </span>
        <h2>Anime World</h2>
        <p className="muted">
          Discover your favourite anime.
        </p>
      </div>
    </div>

    <div className="catalogue-search">
      <input
        type="search"
        placeholder="Search anime..."
      />
    </div>

    <div className="catalogue-section">
      <h3>Featured Anime</h3>

      <div className="catalogue-empty">
        <span>✦</span>
        <h3>Your Anime Collection</h3>
        <p>
          Your authorized anime collection will appear here.
        </p>
      </div>
    </div>

    <div className="catalogue-section">
      <h3>Popular Anime</h3>
      <p className="muted">
        Popular anime will appear here.
      </p>
    </div>

    <div className="catalogue-section">
      <h3>Latest Releases</h3>
      <p className="muted">
        Latest anime will appear here.
      </p>
    </div>

  </section>
)}

{/* MOVIES PAGE */}

{tab === 'Movies' && (
  <section className="panel page movies-page">

    <div className="catalogue-heading">
      <div>
        <span className="catalogue-label">
          TELEGRAMX CINEMA
        </span>
        <h2>Movies World</h2>
        <p className="muted">
          Explore movies from around the world.
        </p>
      </div>
    </div>

    <div className="catalogue-search">
      <input
        type="search"
        placeholder="Search movies..."
      />
    </div>

    <div className="catalogue-section">
      <h3>Featured Movies</h3>

      <div className="catalogue-empty">
        <span>✦</span>
        <h3>Your Movie Collection</h3>
        <p>
          Your authorized movie collection will appear here.
        </p>
      </div>
    </div>

    <div className="catalogue-section">
      <h3>Popular Movies</h3>
      <p className="muted">
        Popular movies will appear here.
      </p>
    </div>

    <div className="catalogue-section">
      <h3>Latest Movies</h3>
      <p className="muted">
        Latest movies will appear here.
      </p>
    </div>

  </section>
)}

  {/* CONTACTS */}

      {tab === 'Contacts' && (
        <section className="panel page">
          <h2>People</h2>

          {users.map(u => (
            <p key={u.id}>
              ● {u.username} <small>{u.email}</small>
            </p>
          ))}
        </section>
      )}

      {/* SETTINGS */}

      {tab === 'Settings' && (
        <section className="panel page">

          <h2>Settings</h2>

          <p>
            Signed in as <b>{me.username}</b>
          </p>

          <p>{me.email}</p>

          <button onClick={logout}>
            Log out
          </button>

          <p className="muted">
            Telegramx starter app. Messages are not
            end-to-end encrypted.
          </p>

        </section>
      )}

    </div>
  );
}

createRoot(
  document.getElementById('root')
).render(<App />);
