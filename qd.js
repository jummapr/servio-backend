const { Client } = require('pg');
(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await c.connect();
  const d = await c.query(`select * from worker_dues where dues_paisa > 0`);
  console.log('DUES:', JSON.stringify(d.rows));
  await c.end();
})().catch(e=>console.error(e.message));
