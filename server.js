const http = require('http');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT || 3000);
const MAX_AUDIO_BYTES = 64 * 1024;
const channels = new Map();
const sessions = new Map();
const notifications = new Map();

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, service: 'wtalk-server', channels: channels.size }));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
});

const io = new Server(server, {
  cors: { origin: true, credentials: false },
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: 256 * 1024,
});

function clean(value, max = 80) {
  return String(value ?? '').trim().slice(0, max);
}

function channelKey(name) {
  return clean(name, 80).toLocaleLowerCase();
}

function getChannel(name, password) {
  const key = channelKey(name);
  if (!key) return null;
  let channel = channels.get(key);
  if (!channel) {
    channel = { name: clean(name), password: String(password ?? ''), users: new Map(), speaker: null };
    channels.set(key, channel);
  }
  return channel;
}

function publicUsers(channel) {
  return [...channel.users.values()].map((user) => ({
    username: user.username,
    isOnline: user.socketId !== null,
    isSpeaking: channel.speaker === user.username,
  })).sort((a, b) => a.username.localeCompare(b.username));
}

function emitUserList(channel) {
  const users = publicUsers(channel);
  io.to(`channel:${channel.name}`).emit('update_user_list', { users });
  for (const user of channel.users.values()) {
    if (user.socketId) io.to(user.socketId).emit('users_list', users);
  }
}

function leaveCurrentChannel(socket) {
  const session = sessions.get(socket.id);
  if (!session || !session.channel) return;
  const channel = session.channel;
  const user = channel.users.get(session.username);
  if (user && user.socketId === socket.id) user.socketId = null;
  if (channel.speaker === session.username) {
    channel.speaker = null;
    io.to(`channel:${channel.name}`).emit('floor_status', { isBusy: false, speaker: '' });
  }
  socket.leave(`channel:${channel.name}`);
  emitUserList(channel);
  session.channel = null;
  session.registeredForNotifications = false;
}

function joinChannel(socket, data, notificationOnly = false) {
  const channelName = clean(data.channelName);
  const password = String(data.password ?? '');
  const username = clean(data.username);
  if (!channelName || !username || (!notificationOnly && !password)) {
    socket.emit('join_result', { success: false, message: 'Username, channel, and password are required.' });
    return false;
  }

  const existingSession = sessions.get(socket.id);
  if (existingSession?.channel) leaveCurrentChannel(socket);
  const channel = getChannel(channelName, password);
  if (!channel || channel.password !== password) {
    socket.emit('join_result', { success: false, message: 'Incorrect channel password.' });
    return false;
  }

  let user = channel.users.get(username);
  if (!user) {
    user = { username, socketId: null, notifications: [] };
    channel.users.set(username, user);
  }
  user.socketId = socket.id;
  sessions.set(socket.id, { username, channel, registeredForNotifications: notificationOnly });
  socket.join(`channel:${channel.name}`);
  if (notificationOnly) {
    socket.emit('offline_notifications', { count: user.notifications.length });
    if (user.notifications.length) {
      for (const notification of user.notifications.splice(0)) socket.emit('offline_notification', notification);
    }
  } else {
    socket.emit('join_result', { success: true, message: `Joined ${channel.name}` });
  }
  emitUserList(channel);
  return true;
}

io.on('connection', (socket) => {
  sessions.set(socket.id, { username: '', channel: null, registeredForNotifications: false });

  socket.on('join_channel', (data = {}) => joinChannel(socket, data, false));
  socket.on('register_notification', (data = {}) => joinChannel(socket, data, true));

  socket.on('request_talk', (data = {}) => {
    const session = sessions.get(socket.id);
    if (!session?.channel || session.username !== clean(data.username) || session.channel.name !== clean(data.channelName)) return;
    const channel = session.channel;
    if (channel.speaker && channel.speaker !== session.username) {
      socket.emit('talk_denied', { message: `${channel.speaker} is speaking.` });
      return;
    }
    channel.speaker = session.username;
    io.to(`channel:${channel.name}`).emit('floor_status', { isBusy: true, speaker: channel.speaker });
    socket.emit('talk_granted');
    emitUserList(channel);
  });

  socket.on('stop_talk', (data = {}) => {
    const session = sessions.get(socket.id);
    if (!session?.channel || session.username !== clean(data.username)) return;
    const channel = session.channel;
    if (channel.speaker === session.username) {
      channel.speaker = null;
      io.to(`channel:${channel.name}`).emit('floor_status', { isBusy: false, speaker: '' });
      emitUserList(channel);
    }
  });

  socket.on('send_audio', (data = {}) => {
    const session = sessions.get(socket.id);
    if (!session?.channel || session.channel.speaker !== session.username) return;
    const audioData = String(data.audioData ?? data.audio ?? '');
    if (!audioData || audioData.length > MAX_AUDIO_BYTES * 2) return;
    socket.to(`channel:${session.channel.name}`).emit('receive_audio', {
      username: session.username,
      audioData,
    });
  });

  socket.on('notify_user', (data = {}) => {
    const session = sessions.get(socket.id);
    if (!session?.channel || session.username !== clean(data.senderUsername)) return;
    const target = clean(data.targetUsername);
    if (!target) return;
    const targetUser = session.channel.users.get(target) || { username: target, socketId: null, notifications: [] };
    session.channel.users.set(target, targetUser);
    const notification = {
      title: clean(data.title, 120) || 'WTalk',
      message: clean(data.message, 240) || `${session.username} is waiting for you in WTalk.`,
      senderUsername: session.username,
      channelName: session.channel.name,
    };
    if (targetUser.socketId) io.to(targetUser.socketId).emit('offline_notification', notification);
    else targetUser.notifications.push(notification);
    emitUserList(session.channel);
  });

  socket.on('disconnect', () => {
    leaveCurrentChannel(socket);
    sessions.delete(socket.id);
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`WTalk server listening on ${PORT}`));
