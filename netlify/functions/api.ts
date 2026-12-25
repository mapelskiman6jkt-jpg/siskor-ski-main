import serverless from 'serverless-http';
import { app } from '../../server.ts';

// The Express app owns authentication, workspace isolation, and API routes.
// NETLIFY is set by Netlify, so server.ts exports the app without binding a port.
export const handler = serverless(app);
