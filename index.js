// index.js
// Minimal Messenger <-> Claude bot for testing
// -----------------------------------------------

const express = require('express');
const axios = require('axios');
require('dotenv').config();
const { checkAvailability, createBooking } = require('./calendar');

const app = express();
app.use(express.json());

const VERIFY_TOKEN = process.env.VERIFY_TOKEN;         // you make this up yourself
const PAGE_ACCESS_TOKEN = process.env.PAGE_ACCESS_TOKEN; // from Facebook Developer dashboard
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY; // from console.anthropic.com
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN; // from @BotFather on Telegram
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;     // your personal chat ID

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

// Sends a push notification to your phone via Telegram when a customer
// needs a human. Fails silently (just logs) if Telegram isn't configured,
// so this never breaks the actual customer conversation.
async function sendAdminAlert(message) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.log('Telegram not configured - skipping admin alert.');
    return;
  }
  try {
    await axios.post(
      `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        chat_id: TELEGRAM_CHAT_ID,
        text: message,
      }
    );
  } catch (err) {
    const details = err.response ? JSON.stringify(err.response.data) : err.message;
    console.error('Error sending Telegram alert:', details);
  }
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
        const isFirstMessage = convo.history.length === 0;

        if (isFirstMessage) {
          try {
            await sendQuickReplies(
              senderId,
              "Hi! 👋 I'm Studio Noma's virtual assistant. What can I help you with?",
              [
                { title: '📸 Headshots', payload: 'HEADSHOTS' },
                { title: '💍 Prenup', payload: 'PRENUP' },
                { title: '📅 Check a date', payload: 'CHECK_DATE' },
                { title: '💰 Pricing', payload: 'PRICING' },
              ]
            );
          } catch (err) {
            console.error('Error sending quick replies:', err.message);
          }
        }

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

          await sendAdminAlert(
            `🚨 Studio Noma - Customer needs a human!\n\n` +
            `Message: "${userText}"\n\n` +
            `Reply to them directly in Meta Business Suite Inbox:\n` +
            `https://business.facebook.com/latest/inbox`
          );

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
// Tools Claude can call when it needs live calendar info.
// Claude decides WHEN to use these based on the conversation - your code
// just executes whichever one it asks for and hands the result back.
// -----------------------------------------------
const TOOLS = [
  {
    name: 'check_availability',
    description: 'Check whether a specific date is available for booking. Use this whenever a customer asks if a date is free/open.',
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: "Date in YYYY-MM-DD format, e.g. '2026-08-15'" },
      },
      required: ['date'],
    },
  },
  {
    name: 'create_booking',
    description: 'Create an actual booking/reservation for a specific date. Only use this AFTER the customer has confirmed they want to book and you have their name, contact info, and which service they want.',
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
        customerName: { type: 'string' },
        contactInfo: { type: 'string', description: 'Phone number or other contact detail' },
        notes: { type: 'string', description: 'Which service/package they want (e.g. "corporate headshots", "prenup shoot"), plus any extra details' },
      },
      required: ['date', 'customerName', 'contactInfo'],
    },
  },
];

// Executes whichever tool Claude asked for and returns the result as a
// plain object, which gets sent back to Claude as the tool_result.
async function runTool(toolName, toolInput) {
  if (toolName === 'check_availability') {
    return await checkAvailability(toolInput.date);
  }
  if (toolName === 'create_booking') {
    // Re-check availability right before booking - closes the gap where
    // two customers ask about the same date within seconds of each other
    // and both get told "yes" before either actually books.
    const freshCheck = await checkAvailability(toolInput.date);
    if (!freshCheck.available) {
      return {
        success: false,
        error: 'date_no_longer_available',
        message: `Sorry, ${toolInput.date} just got booked by someone else. Please suggest a different date to the customer.`,
        existingEvents: freshCheck.existingEvents,
      };
    }

    const result = await createBooking(toolInput);
    if (result.success) {
      await sendAdminAlert(
        `✅ New booking confirmed!\n\n` +
        `Date: ${toolInput.date}\n` +
        `Name: ${toolInput.customerName}\n` +
        `Contact: ${toolInput.contactInfo}\n` +
        `Service: ${toolInput.notes || 'not specified'}\n\n` +
        `View in calendar: ${result.eventLink}`
      );
    }
    return result;
  }
  return { error: `Unknown tool: ${toolName}` };
}

// -----------------------------------------------
// 3. Ask Claude for a reply (handles tool use automatically)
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

CALENDAR / BOOKING TOOLS:
You have access to a live calendar for checking shoot date availability
and creating bookings.
- Use the check_availability tool whenever a customer asks if a specific
  date is open for a shoot. Never guess or assume availability yourself.
- Use the create_booking tool ONLY after the customer has clearly
  confirmed they want to book, and you've collected their name, contact
  number, and which service they're booking (e.g. "prenup shoot," "corporate
  headshots").
- Always read back the date, name, contact, and service to the customer
  for confirmation before actually calling create_booking.
- After create_booking succeeds, ALWAYS send a clear confirmation message
  that explicitly restates: the confirmed date, the service booked, and
  a note that the team will follow up regarding the down payment. Example
  format: "You're booked! ✅ [Date] for [service]. Our team will follow up
  shortly about the down payment to secure your slot." Keep it warm but
  make sure those specific details are always included, every time.
- If create_booking fails or returns an error, do NOT tell the customer
  they're booked. Apologize and say the team will confirm manually.
- If create_booking returns success: false with error "date_no_longer_available",
  tell the customer that date just got taken by someone else (this can
  happen if two people ask at the same time), apologize, and offer to
  check a different date for them.

IMPORTANT RULES:
- Pricing above are rough market benchmarks, not locked-in rates — always
  frame prices as "starting at" or "roughly," and offer to confirm exact
  pricing once you know more about what the customer needs
- If asked something you genuinely don't know (e.g. specific past client
  work, legal/contract questions), say you'll check with the team and
  someone will follow up shortly. Do NOT make up details.
- If something goes wrong with the calendar tools, apologize and say
  you'll have the team confirm manually.
`.trim();

  // This loop lets Claude call a tool, get the result, then either call
  // another tool or give a final text reply - repeating until it's done.
  let keepGoing = true;
  let finalReplyText = '';

  while (keepGoing) {
    const response = await axios.post(
      'https://api.anthropic.com/v1/messages',
      {
        model: 'claude-sonnet-4-6',
        max_tokens: 500,
        system: SYSTEM_PROMPT,
        messages: convo.history,
        tools: TOOLS,
      },
      {
        headers: {
          'x-api-key': ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
      }
    );

    const content = response.data.content;

    // Save Claude's full response (may include tool_use blocks) to history
    convo.history.push({ role: 'assistant', content });

    const toolUseBlocks = content.filter((block) => block.type === 'tool_use');

    if (toolUseBlocks.length === 0) {
      // No tools requested - this is Claude's final answer for this turn
      finalReplyText = content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n');
      keepGoing = false;
    } else {
      // Execute each requested tool and send the results back to Claude
      const toolResults = [];
      for (const toolUse of toolUseBlocks) {
        console.log(`Claude is calling tool: ${toolUse.name}`, toolUse.input);
        let result;
        try {
          result = await runTool(toolUse.name, toolUse.input);
        } catch (err) {
          console.error(`Error running tool ${toolUse.name}:`, err.message);
          result = { error: err.message };
        }
        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolUse.id,
          content: JSON.stringify(result),
        });
      }
      convo.history.push({ role: 'user', content: toolResults });
      // Loop continues - Claude will see the tool result and respond again
    }
  }

  // Keep history from growing forever, but NEVER cut in the middle of a
  // tool_use/tool_result exchange - that corrupts the conversation and
  // causes every future message to fail. Only trim at a safe point: a
  // message that's a plain user text turn (not a tool_result payload).
  const MAX_HISTORY = 20;
  if (convo.history.length > MAX_HISTORY) {
    let cutIndex = convo.history.length - MAX_HISTORY;
    while (
      cutIndex < convo.history.length &&
      !(convo.history[cutIndex].role === 'user' && typeof convo.history[cutIndex].content === 'string')
    ) {
      cutIndex++;
    }
    // If we couldn't find a safe cut point, just leave history as-is this
    // round rather than risk corrupting it.
    if (cutIndex < convo.history.length) {
      convo.history = convo.history.slice(cutIndex);
    }
  }

  return finalReplyText;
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

// Sends a message with tappable quick-reply buttons underneath it.
// options is an array like: [{ title: '📸 Headshots', payload: 'HEADSHOTS' }]
// When tapped, Messenger sends the button's title back as a normal text
// message - so no special handling is needed on the receiving end, it
// flows through the bot exactly like anything the customer typed.
async function sendQuickReplies(senderId, text, options) {
  await axios.post(
    `https://graph.facebook.com/v20.0/me/messages?access_token=${PAGE_ACCESS_TOKEN}`,
    {
      recipient: { id: senderId },
      message: {
        text,
        quick_replies: options.map((opt) => ({
          content_type: 'text',
          title: opt.title,
          payload: opt.payload,
        })),
      },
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
