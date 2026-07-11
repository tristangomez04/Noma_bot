# Messenger + Claude Test Bot

A minimal bot that connects a Facebook Page's Messenger to Claude, so it can
auto-reply to customer inquiries. Built for learning/testing — not
production-hardened yet.

## What you need first

1. A Facebook Page (create one for free at facebook.com/pages/create)
2. A Facebook Developer App with the Messenger product added
   (developers.facebook.com -> My Apps -> Create App -> Business)
3. A Page Access Token (generated inside your Facebook App's Messenger settings)
4. An Anthropic API key (console.anthropic.com -> Get API Keys)
5. Node.js installed on your computer (nodejs.org), OR an account on
   Railway.app / Render.com to deploy without installing anything locally

## Local setup (for testing on your own computer)

1. Install dependencies:
   npm install

2. Copy .env.example to .env and fill in your real tokens:
   cp .env.example .env

3. Edit the SYSTEM_PROMPT inside index.js with the real business's info
   (hours, products, pricing, policies).

4. Run the server:
   npm start

   You should see: "Bot server running on port 3000"

## Making Facebook able to reach your bot

Facebook needs to send messages to a public URL, not "localhost". Two options:

Option A — Quick test (temporary URL):
   Install ngrok (ngrok.com), then run:
   ngrok http 3000
   This gives you a temporary public URL like https://abcd1234.ngrok.io
   Use THIS url (plus /webhook) as your Facebook webhook URL.

Option B — Deploy properly (recommended once it's working):
   Push this project to Railway.app or Render.com (both have free tiers
   and can run a Node.js app from a GitHub repo in a few clicks). You'll
   get a permanent URL like https://your-bot.up.railway.app

## Connecting the webhook in Facebook

1. In your Facebook App dashboard -> Messenger -> Settings -> Webhooks
2. Click "Add Callback URL"
3. Callback URL: https://YOUR-URL-HERE/webhook
4. Verify Token: must match VERIFY_TOKEN in your .env file exactly
5. Subscribe to the "messages" field
6. Subscribe your Facebook Page to the app

## Testing it

1. Add yourself (or a friend) as a Page tester inside the Facebook App
   (Roles -> Testers), since without App Review only testers can message it
2. Message the Facebook Page directly on Messenger
3. Watch your terminal logs — you should see the incoming message,
   then a reply should appear on Messenger within a couple seconds

## Next steps once this works

- Give each business its own SYSTEM_PROMPT (move this into a database
  instead of hardcoding, once you have more than one client)
- Add a way for the business owner to take over the conversation manually
- Add basic logging/storage (Supabase or similar) instead of in-memory history
- Apply for Facebook App Review so it can message the general public,
  not just testers (needed before going live with a real client)
