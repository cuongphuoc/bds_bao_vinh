// PM2: keeps the backend running and restarts it after a crash or reboot.
//   npm install -g pm2
//   pm2 start deploy/ecosystem.config.js     (from the backend folder)
//   pm2 save && pm2 startup                  (Linux: start on boot; Windows: npm i -g pm2-windows-startup && pm2-startup install)
// The port comes from .env (PORT) unless the server environment already sets PORT.
const path = require('path');
module.exports = {
  apps: [{
    name: 'ebv-vr360-api',
    script: 'server.js',
    cwd: path.join(__dirname, '..'),
    instances: 1,
    autorestart: true,
    max_memory_restart: '300M',
    env: { NODE_ENV: 'production' },
  }],
};
