import express from 'express';
import serverless from 'serverless-http';

const app = express();

app.use(express.json({ limit: '4mb' }));

app.get('/api/health', (_req, res) => {
  res.status(200).json({
    ok: true,
    platform: 'netlify-functions',
    timezone: 'Asia/Jakarta (WIB / UTC+7)',
  });
});

app.use('/api', (_req, res) => {
  res.status(200).json({
    ok: true,
    clientSideMode: true,
    message: 'Endpoint aktif pada mode klien/Firebase.',
  });
});

export const handler = serverless(app);
