const http = require('node:http');
const app = require('./app');
const connectDB = require('./config/db');
const { initializeSocket } = require('./config/socket');
const { sweep } = require('./services/room');

async function start() {
  if (!process.env.JWT_SECRET || !process.env.MONGO_URI) throw new Error('Set JWT_SECRET and MONGO_URI before starting the backend');
  app.locals.programme = require('./services/programme').loadProgramme(process.env.PILOT_SCHEDULE_FILE);
  await connectDB();
  const server = http.createServer(app);
  initializeSocket(server, app);
  const clean = () => sweep(app.locals.closeRoom);
  await clean();
  let cleaning = false;
  setInterval(async () => {
    if (cleaning) return;
    cleaning = true;
    try { await clean(); } catch (error) { console.error(error); } finally { cleaning = false; }
  }, 60000).unref();
  server.listen(process.env.PORT || 5000, () => console.log(`Backend listening on ${server.address().port}`));
}

start().catch(error => { console.error(error.message); process.exit(1); });
