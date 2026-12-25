# Google OAuth setup for SISKOR-SKI

This integration is per Firebase workspace. Each user authorizes their own Google account. Google refresh tokens are encrypted with AES-256-GCM before being stored in that user's Firestore workspace. Never commit real credentials or token-encryption keys.

## Backend environment variables

Set these values in the backend hosting provider's secret/environment-variable settings:

- `FIREBASE_SERVICE_ACCOUNT_JSON`: Firebase service-account JSON for the SISKOR-SKI backend. Store as a secret in the hosting provider; never commit it.
- `FIREBASE_PROJECT_ID`: `siskor-ski`.
- `GEMINI_API_KEY`: the application owner's Gemini API key, backend only, if centralized AI grading is enabled.
- `GOOGLE_OAUTH_CLIENT_ID`: OAuth 2.0 Web application client ID from Google Cloud.
- `GOOGLE_OAUTH_CLIENT_SECRET`: OAuth client secret. Backend only.
- `GOOGLE_OAUTH_REDIRECT_URI`: exact backend callback URL:
  `https://YOUR-BACKEND-DOMAIN/api/integrations/google/callback`
- `GOOGLE_TOKEN_ENCRYPTION_KEY`: exactly 32 random bytes, encoded as 64 hexadecimal characters (or base64 for exactly 32 bytes). Generate a new private key for production and keep a secure backup. Changing it later makes previously stored refresh tokens unreadable.
- `APP_PUBLIC_URL`: public frontend URL, for example `https://YOUR-APP-DOMAIN/workspace.html` (halaman React SISKOR-SKI).

The existing `GEMINI_API_KEY` remains a backend-only application key for centralized AI processing. Do not place it in frontend environment variables or ask every user to enter it.

## Google Cloud configuration

1. Select the Google Cloud project that owns the OAuth application.
2. Enable Google Drive API. Gmail API is not needed because Gmail mailbox access and sending are not implemented.
3. Configure the OAuth consent screen with the app name, support contact, developer contact, and authorized domains.
4. Create an OAuth client with application type **Web application**.
5. Add the frontend domain under Authorized JavaScript origins if Firebase popup identity linking is used.
6. Add the exact value of `GOOGLE_OAUTH_REDIRECT_URI` under Authorized redirect URIs.
7. Configure the consent screen scopes requested by this backend:
   - `openid`, `email`, `profile`
   - `https://www.googleapis.com/auth/drive.readonly`
8. During testing, add test-user Google accounts to the OAuth consent screen. Before general public use, complete Google's verification requirements for the scopes and publish the consent screen as appropriate.

Google may classify Drive permissions as sensitive/restricted. Production availability can require app verification and a privacy policy explaining data access, retention, and deletion.

## Firebase Authentication

Enable the Google provider in Firebase Authentication for project `siskor-ski`. This allows the app to link a user's Google identity to the existing Firebase workspace identity without changing that workspace UID.

## Important deployment requirement

The OAuth callback and authenticated API routes must run on a real Node.js backend with Firebase Admin credentials and the environment variables above. GitHub Pages only serves static frontend files and cannot run the Express backend. The Netlify function has now been changed to mount the Express app, but the site must still be deployed to a Netlify account and configured with all backend secrets before OAuth can work. The GitHub Pages address by itself will not activate these APIs.

## Security and user behavior

- Each user's OAuth state is short-lived and one-time, and binds the callback to the verified Firebase UID that started the connection.
- Refresh tokens are encrypted at rest; they are never returned to the browser.
- Drive import uses the connected user's own permissions, so a private file can be imported if that user can read it.
- The Google identity provides the user's verified email address. Mailbox access and Gmail sending are not requested yet; add the narrowest required Gmail scope only when a concrete email feature is implemented and tested.
- Disconnecting Google deletes the encrypted refresh token from that user's workspace. The user should also revoke SISKOR-SKI access in their Google Account if they want to revoke the grant at Google's side.
- Do not share a single user's Drive Bridge URL, Google refresh token, or private OAuth credentials with other users.


## Two-user isolation test before enabling Stage 3

The repository includes a non-destructive integration test at `scripts/test-tenant-isolation.ts`. It creates two temporary rubrics under two different Firebase identities, verifies that neither identity can list or read the other's rubric, checks that unauthenticated access is rejected, and deletes the temporary rubrics afterward.

Run it only after the backend is deployed and two separate Google-linked Firebase accounts exist. In a private local terminal (not in chat), set:

- `TEST_API_BASE_URL`: the deployed backend origin (for same-origin Netlify, the site origin).
- `TEST_USER_A_TOKEN`: a fresh Firebase ID token for account A.
- `TEST_USER_B_TOKEN`: a fresh Firebase ID token for account B.

Then run `npm run test:tenant-isolation`. Never commit the tokens, put them in a source file, or send them in a chat message. The test fails if the two tokens belong to the same Firebase UID. A PASS is required before Stage 3; it does not replace manual checks of Google Drive account separation.
