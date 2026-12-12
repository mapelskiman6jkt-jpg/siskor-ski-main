import serverless from 'serverless-http';
import { app } from '../../server.ts';

export const handler = serverless(app, {
  binary: [
    'application/zip',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/octet-stream',
  ],
});
