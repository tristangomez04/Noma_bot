// index.js
// Minimal Messenger <-> Claude bot for testing
// -----------------------------------------------

const express = require('express');
const axios = require('axios');
require('dotenv').config();

const app = express();
app.use(express.json());

const VERIFY_TOKEN = process.env.VERIFY_TOKEN;         // you make this up yourself
const PAGE_ACCESS_TOKEN = process.env.PAGE_ACCESS_TOKEN; // from Facebook Developer dashboard
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY; // from console.anthropic.com

// Simple in-memory store of conversation history per user (fine for testing only)
const conversations = {};

// -----------------------------------------------
// 1. Webhook verification (Facebook calls this once when you set up the webhook)
// -----------------------------------------------
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  console.log('Verification attempt received.');
  console.log('  mode:', mode);
  console.log('  token received:', token);
  console.log('  token expected:', VERIFY_TOKEN);

  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('Webhook verified successfully.');
    res.status(200).send(challenge);
  } else {
    console.log('Webhook verification FAILED - token or mode mismatch.');
    res.sendStatus(403);
  }
});

// -----------------------------------------------
// 2. Receiving messages from Messenger
// -----------------------------------------------
app.post('/webhook', async (req, res) => {
  const body = req.body;

  if (body.object === 'page') {
    for (const entry of body.entry) {
      const event = entry.messaging[0];
      const senderId = event.sender.id;

      if (event.message && event.message.text) {
        const userText = event.message.text;
        console.log(`Message from ${senderId}: ${userText}`);

        try {
          const replyText = await getClaudeReply(senderId, userText);
          await sendMessage(senderId, replyText);
        } catch (err) {
          console.error('Error handling message:', err.message);
          await sendMessage(senderId, "Sorry, something went wrong on our end. Please try again.");
        }
      }
    }
    res.status(200).send('EVENT_RECEIVED');
  } else {
    res.sendStatus(404);
  }
});

// -----------------------------------------------
// 3. Ask Claude for a reply
// -----------------------------------------------
async function getClaudeReply(senderId, userText) {
  if (!conversations[senderId]) {
    conversations[senderId] = [];
  }

  // Add the new user message to this user's history
  conversations[senderId].push({ role: 'user', content: userText });

  // EDIT THIS: this is where you put the business's info, tone, FAQs, policies
  const SYSTEM_PROMPT = `
You are a helpful customer service assistant for [BUSINESS NAME].
Business info:
- Hours: [e.g. Mon-Sat 9am-6pm]
- Products/services: [describe briefly]
- Pricing: [key prices or "contact us for a quote"]
- Delivery/policies: [describe briefly]

Keep replies short, friendly, and conversational (like a real Messenger reply, not an email).
If you don't know the answer, say you'll check with the team and get back to them.
Reply in whatever language the customer used (English, Tagalog, or Taglish).
`.trim();

  const response = await axios.post(
    'https://api.anthropic.com/v1/messages',
    {
      model: 'claude-sonnet-4-6',
      max_tokens: 300,
      system: SYSTEM_PROMPT,
      messages: conversations[senderId],
    },
    {
      headers: {
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
    }
  );

  const replyText = response.data.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');

  // Save Claude's reply into history too, so it remembers the conversation
  conversations[senderId].push({ role: 'assistant', content: replyText });

  // Keep history from growing forever (last 10 messages is plenty for testing)
  if (conversations[senderId].length > 10) {
    conversations[senderId] = conversations[senderId].slice(-10);
  }

  return replyText;
}

// -----------------------------------------------
// 4. Send the reply back to Messenger
// -----------------------------------------------
async function sendMessage(senderId, text) {
  await axios.post(
    `https://graph.facebook.com/v20.0/me/messages?access_token=${PAGE_ACCESS_TOKEN}`,
    {
      recipient: { id: senderId },
      message: { text },
    }
  );
}

// -----------------------------------------------
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Bot server running on port ${PORT}`));
