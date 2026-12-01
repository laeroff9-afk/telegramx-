import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';
import './style.css';

const API = '';

function App() {
  const [token, setToken] = useState(localStorage.getItem('tx_token') || '');
  const [me, setMe] = useState(null);
  const [users, setUsers] = useState([]);
  const [selected, setSelected] = useState(null);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const [tab, setTab] = useState('Chats');
  const [movies, setMovies] = useState([]);
  const [movieUrl, setMovieUrl] = useState('');
  const [movieTitle, setMovieTitle] = useState('');
  const [authMode, setAuthMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [error, setError] = useState('');
  const [socket, setSocket] = useState(null);

  async function request(path, options = {}) {
    const res = await fetch(API + path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(options.headers || {})
      }
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  async function loadApp() {
    try {
      const data = await request('/api/me');
      setMe(data.user);

      const [u, m] = await Promise.all([
        request('/api/users'),
        request('/api/movies')
      ]);

      setUsers(u.users);
      setMovies(m.movies);
    } catch (e) {
      setToken('');
      localStorage.removeItem('tx_token');
    }
  }

  useEffect(() => {
    if (token) loadApp();
  }, [token]);

  useEffect(() => {
    if (!token || tab !== 'Movies') return;

    const timer = setInterval(async () => {
      try {
        const d = await request('/api/movies');
        setMovies(d.movies);
      } catch {}
    }, 10000);

    return () => clearInterval(timer);
  }, [token, tab]);

useEffect(() => {
  if (!token || !me) return;

  const s = io({ auth: { token } });

  // Receive new private messages
  s.on('new_message', msg => {
    if (
      selected &&
      msg.senderId === selected.id &&
      msg.receiverId === me.id
    ) {
      setMessages(old => {
        if (old.some(m => m.id === msg.id)) return old;
        return [...old, msg];
      });
    }
  });

  // Update contacts when someone comes online or goes offline
  s.on('user_status', status => {
    setUsers(old =>
      old.map(user =>
        user.id === status.userId
          ? { ...user, online: status.online }
          : user
      )
    );

    setSelected(old =>
      old && old.id === status.userId
        ? { ...old, online: status.online }
        : old
    );
  });

  setSocket(s);

  return () => {
    s.disconnect();
  };
}, [token, me?.id, selected?.id]);

  async function authenticate(e) {
    e.preventDefault();
    setError('');

    try {
      const data = await request('/api/' + authMode, {
        method: 'POST',
        body: JSON.stringify({ email, password, username })
      });

      localStorage.setItem('tx_token', data.token);
      setToken(data.token);
    } catch (e) {
      setError(e.message);
    }
  }

  async function openChat(user) {
    setSelected(user);
    setError('');

    try {
      const d = await request('/api/messages/' + user.id);
      setMessages(d.messages);
    } catch (e) {
      setError(e.message);
    }
  }

  async function sendMessage(e) {
    e.preventDefault();

    if (!text.trim() || !selected) return;

    try {
      const d = await request('/api/messages', {
        method: 'POST',
        body: JSON.stringify({
          receiverId: selected.id,
          text
        })
      });

      setMessages(old => [...old, d.message]);
      setText('');
    } catch (e) {
      setError(e.message);
    }
  }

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

  function logout() {
    localStorage.removeItem('tx_token');
    setToken('');
    setMe(null);
    setSelected(null);
  }

  function messageIsMine(m) {
  return (
    m.senderId === me.id ||
    m.sender_id === me.id ||
    m.from === me.id
  );
  }

  function messageTime(m) {
    const date = m.createdAt || m.created_at;
    return date ? new Date(date).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    }) : '';
  }

  if (!token || !me) {
    return (
      <main className="auth">
        <div className="brand">✦ Telegramx</div>
        <p className="muted">Messages, people and shared movie links.</p>

        <form onSubmit={authenticate} className="panel">
          <h2>{authMode === 'login' ? 'Welcome back' : 'Create your account'}</h2>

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

          <button>
            {authMode === 'login' ? 'Log in' : 'Create account'}
          </button>

          <p
            className="switch"
            onClick={() => setAuthMode(authMode === 'login' ? 'register' : 'login')}
          >
            {authMode === 'login'
              ? 'New here? Create an account'
              : 'Already registered? Log in'}
          </p>
        </form>
      </main>
    );
  }

  return (
    <div className="app instagram-app">

      <header className="main-header">
        <div>
          <b>✦ Telegramx</b>
          <small>{me.username} · online</small>
        </div>

        <button className="ghost" onClick={logout}>Log out</button>
      </header>

      <nav>
        {['Chats', 'Movies', 'Contacts', 'Settings'].map(t => (
          <button
            className={tab === t ? 'active' : ''}
            onClick={() => {
              setTab(t);
              setSelected(null);
            }}
            key={t}
          >
            {t}
          </button>
        ))}
      </nav>

      {error && (
        <div className="notice" onClick={() => setError('')}>
          {error} ×
        </div>
      )}

      {tab === 'Chats' && (
        <section className="chat-layout">

          <aside className={`inbox-panel ${selected ? 'inbox-hidden' : ''}`}>
            <div className="inbox-heading">
              <h2>{me.username}</h2>
              <span>✎</span>
            </div>

            <h3>Messages</h3>

            {users.filter(u => u.id !== me.id).length === 0 && (
              <p className="empty">No contacts yet.</p>
            )}

            {users.filter(u => u.id !== me.id).map(u => (
              <button
                className={`chat-user ${selected?.id === u.id ? 'chosen' : ''}`}
                key={u.id}
                onClick={() => openChat(u)}
              >
                <span className={`avatar ${u.online ? 'is-online' : ''}`}>
  {u.profilePhoto ? (
    <img src={u.profilePhoto} alt={u.username} />
  ) : (
    u.username[0]?.toUpperCase()
  )}

  {u.online && <i className="online-dot"></i>}
</span>

                <span className="chat-user-info">
                  <b>{u.username}</b>
                  <small>Tap to open conversation</small>
                </span>
              </button>
            ))}
          </aside>

          <section className={`conversation-panel ${selected ? 'conversation-open' : ''}`}>

            {selected ? (
              <>
                <div className="conversation-header">
                  <button
                    className="back-button"
                    onClick={() => setSelected(null)}
                  >
                    ‹
                  </button>

                  <span className={`avatar ${selected.online ? 'is-online' : ''}`}>
  {selected.profilePhoto ? (
    <img src={selected.profilePhoto} alt={selected.username} />
  ) : (
    selected.username[0]?.toUpperCase()
  )}

  {selected.online && <i className="online-dot"></i>}
</span>

                  <div className="conversation-user">
                    <b>{selected.username}</b>
                    <small>Telegramx conversation</small>
                  </div>
                </div>

                <div className="messages">
                  {messages.length === 0 && (
                    <div className="empty-chat">
                      <span className="avatar large-avatar">
                        {selected.username[0]?.toUpperCase()}
                      </span>
                      <h3>{selected.username}</h3>
                      <p>Start a conversation on Telegramx.</p>
                    </div>
                  )}

                  {messages.map((m, index) => (
                    <div
                      className={`message-row ${messageIsMine(m) ? 'message-right' : 'message-left'}`}
                      key={m.id || index}
                    >
                      {!messageIsMine(m) && (
                        <span className="message-avatar">
                          {selected.username[0]?.toUpperCase()}
                        </span>
                      )}

                      <div className={`bubble ${messageIsMine(m) ? 'mine' : 'theirs'}`}>
                        <div>{m.text}</div>
                        <small>{messageTime(m)}</small>
                      </div>
                    </div>
                  ))}
                </div>

                <form onSubmit={sendMessage} className="composer">
                  <span className="composer-icon">☺</span>

                  <input
                    value={text}
                    onChange={e => setText(e.target.value)}
                    placeholder="Message..."
                  />

                  <button disabled={!text.trim()}>Send</button>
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

      {tab === 'Movies' && (
        <section className="panel page">
          <h2>Movie link hub</h2>

          <p className="muted">
            Links shared in Telegram groups or channels where your collector bot
            can receive messages appear here. YouTube titles and thumbnails are
            fetched automatically when available. Updates refresh every 10 seconds.
          </p>

          <form className="movieform" onSubmit={addMovie}>
            <input
              placeholder="Movie title (optional for YouTube)"
              value={movieTitle}
              onChange={e => setMovieTitle(e.target.value)}
            />

            <input
              type="url"
              placeholder="https://example.com"
              value={movieUrl}
              onChange={e => setMovieUrl(e.target.value)}
              required
            />

            <button>Add link</button>
          </form>

          {movies.map(m => (
            <article className="movie" key={m.id}>
              {m.thumbnail && (
                <a className="movie-thumb" href={m.url} target="_blank" rel="noreferrer">
                  <img src={m.thumbnail} alt={m.title || 'Video thumbnail'} loading="lazy" />
                </a>
              )}

              <div className="movie-info">
                <b>{m.title || 'Shared movie link'}</b>
                <small>
                  {m.addedBy}
                  {m.createdAt ? ' · ' + new Date(m.createdAt).toLocaleDateString() : ''}
                </small>
                <a href={m.url} target="_blank" rel="noreferrer">
                  Open original video or link ↗
                </a>
              </div>
            </article>
          ))}
        </section>
      )}

      {tab === 'Contacts' && (
        <section className="panel page">
          <h2>People</h2>

          {users.filter(u => u.id !== me.id).map(u => (
            <p key={u.id}>
              ● {u.username} <small>{u.email}</small>
            </p>
          ))}
        </section>
      )}

      {tab === 'Settings' && (
        <section className="panel page">
          <h2>Settings</h2>
          <p>Signed in as <b>{me.username}</b></p>
          <p>{me.email}</p>
          <button onClick={logout}>Log out</button>
          <p className="muted">
            Telegramx starter app. Messages are not end-to-end encrypted.
          </p>
        </section>
      )}

    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
