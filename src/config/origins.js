const origins = (process.env.CLIENT_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000').split(',').map(value => value.trim());
module.exports = { origin: origins };
