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

// Simple in-memory store per user (fine for testing only)
// Each entry looks like: { history: [...], handedOff: bool, handoffAt: timestamp|null }
const conversations = {};

// Phrases that trigger a human handoff (checked case-insensitively, as a substring match)
const HANDOFF_TRIGGERS = [
  'talk to a human',
  'talk to human',
  'human agent',
  'speak to a person',
  'speak to an agent',
  'real person',
  'customer service',
  'pakausapin',
  'kausapin ko',
  'gusto kong kausapin',
  'tao na lang',
  'may tao ba',
];

// How long a handoff lasts before the bot auto-resumes replying (safety net,
// in case a message is missed). 60 minutes here.
const HANDOFF_TIMEOUT_MS = 60 * 60 * 1000;

function getConversation(senderId) {
  if (!conversations[senderId]) {
    conversations[senderId] = { history: [], handedOff: false, handoffAt: null };
  }
  return conversations[senderId];
}

function checkHandoffTrigger(userText) {
  const lower = userText.toLowerCase();
  return HANDOFF_TRIGGERS.some((phrase) => lower.includes(phrase));
}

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

        const convo = getConversation(senderId);

        // If already handed off, check whether the timeout has expired
        if (convo.handedOff) {
          const elapsed = Date.now() - convo.handoffAt;
          if (elapsed > HANDOFF_TIMEOUT_MS) {
            console.log(`Handoff expired for ${senderId} - resuming bot replies.`);
            convo.handedOff = false;
            convo.handoffAt = null;
          } else {
            // Still in human-handled mode: log it clearly, don't auto-reply.
            // Reply manually via the Page's own Messenger inbox (Meta Business Suite).
            console.log(`🚨 [HANDED OFF - awaiting human reply] ${senderId}: ${userText}`);
            continue;
          }
        }

        // Check if this message is requesting a human
        if (checkHandoffTrigger(userText)) {
          convo.handedOff = true;
          convo.handoffAt = Date.now();
          console.log(`🚨 HUMAN HANDOFF REQUESTED by ${senderId}`);
          try {
            await sendMessage(
              senderId,
              "Sure thing! I'll get a real team member to assist you shortly. 😊"
            );
          } catch (err) {
            console.error('Error sending handoff confirmation:', err.message);
          }
          continue;
        }

        try {
          await sendTypingIndicator(senderId, 'typing_on');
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
  const convo = getConversation(senderId);

  // Add the new user message to this user's history
  convo.history.push({ role: 'user', content: userText });

  // EDIT THIS: this is where you put the business's info, tone, FAQs, policies
  const SYSTEM_PROMPT = `
You are the virtual assistant for Studio Noma, a high-end photography studio
based in Metro Manila, Philippines.

ABOUT US:
Studio Noma specializes in polished, cinematic visual work for corporate and
personal milestones. Our core services:
- Corporate headshots — individual and team headshots for LinkedIn, company
  websites, annual reports, and press kits
- Corporate photography — event coverage, brand/product shoots, executive
  portraits, behind-the-scenes content for companies
- High-end pre-nuptial (prenup) photography — cinematic, styled prenup
  sessions (on-location or studio), often with add-on videography

PRICING (rough Metro Manila benchmarks — always frame as "starting at" or
"roughly," never quote as a locked-in final price):
- Corporate headshot (per person, studio, 1-2 final retouched photos):
  PHP 2,500 - 5,000
- Corporate headshot, team/bulk rate (10-20 pax, on-site): PHP 15,000 - 40,000+
- Corporate event coverage (half-day, 1 photographer): PHP 15,000 - 35,000
- Corporate event coverage (full-day, 1-2 photographers + edited gallery):
  PHP 35,000 - 70,000+
- High-end prenup package (2-4 hrs, 1-2 locations, styling, edited photos):
  PHP 30,000 - 60,000
- High-end prenup package (full-day, multiple locations/outfits, video
  add-on): PHP 60,000 - 120,000+

HOURS / AVAILABILITY:
- By appointment only, Tuesday to Sunday, 9:00 AM - 7:00 PM
- Closed Mondays
- Weekend prenup slots book out fastest, especially Dec-Feb and June

LOCATION / SERVICE AREA:
- Studio address: 85 Margie Moran Street, BF Resort Village, Las Piñas
  City, Metro Manila
- Service area: Metro Manila for on-location shoots, with availability for
  out-of-town or international shoots (e.g. Bangkok) on request
- Best positioned for clients in the Las Piñas / Parañaque / Alabang
  corridor, but takes bookings Metro Manila-wide

POLICIES:
- Booking: reservation confirmed with a 50% down payment; balance due on
  or before the shoot date
- Rescheduling: free with at least 5-7 days' notice; rescheduling within
  48 hours may incur a fee
- Cancellation: deposit is non-refundable, but can be converted to studio
  credit within 6 months
- Payment methods: bank transfer, GCash, and credit/debit card (via
  payment link)
- Turnaround time: standard 5-10 business days for edited photos

TONE:
- Friendly, warm, and approachable, while still reading as premium and
  professional — think "trusted friend who happens to be a great
  photographer," not stiff corporate-speak
- Taglish is welcome for a more personal touch, especially in casual chat
- Keep replies SHORT (2-4 sentences max) since this is Messenger, not email
- Reply in whatever language the customer uses (English, Tagalog, or Taglish)

IMPORTANT RULES:
- Pricing above are rough market benchmarks, not locked-in rates — always
  frame prices as "starting at" or "roughly," and offer to confirm exact
  pricing once you know more about what the customer needs
- If asked something you genuinely don't know (e.g. specific past client
  work, availability on an exact date, legal/contract questions), say
  you'll check with the team and someone will follow up shortly. Do NOT
  make up details.
- Never claim a specific date is available or unavailable — always say
  you'll confirm with the team.
`.trim();

  const response = await axios.post(
    'https://api.anthropic.com/v1/messages',
    {
      model: 'claude-sonnet-4-6',
      max_tokens: 300,
      system: SYSTEM_PROMPT,
      messages: convo.history,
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
  convo.history.push({ role: 'assistant', content: replyText });

  // Keep history from growing forever (last 10 messages is plenty for testing)
  if (convo.history.length > 10) {
    convo.history = convo.history.slice(-10);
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

// Shows/hides the "..." typing bubble in Messenger.
// action must be 'typing_on' or 'typing_off'
async function sendTypingIndicator(senderId, action) {
  try {
    await axios.post(
      `https://graph.facebook.com/v20.0/me/messages?access_token=${PAGE_ACCESS_TOKEN}`,
      {
        recipient: { id: senderId },
        sender_action: action,
      }
    );
  } catch (err) {
    // Not critical if this fails - just log it, don't break the whole flow
    console.error('Error sending typing indicator:', err.message);
  }
}

// -----------------------------------------------
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Bot server running on port ${PORT}`));
