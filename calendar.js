// calendar.js
// Handles all Google Calendar interactions: checking availability and
// creating bookings. Uses a Google Service Account (no OAuth login flow
// needed - the calendar is just shared with the service account's email).
// -----------------------------------------------

const { google } = require('googleapis');

const CALENDAR_ID = process.env.GOOGLE_CALENDAR_ID;

// The service account JSON key is stored as a single-line env var
// (see README for how to set this up in Railway).
function getAuthClient() {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY);
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/calendar'],
  });
}

function getCalendarClient() {
  const auth = getAuthClient();
  return google.calendar({ version: 'v3', auth });
}

// Checks whether a given date (format: 'YYYY-MM-DD') has any existing
// bookings. Returns { available: bool, existingEvents: [...] }
async function checkAvailability(date) {
  const calendar = getCalendarClient();

  const timeMin = new Date(`${date}T00:00:00`).toISOString();
  const timeMax = new Date(`${date}T23:59:59`).toISOString();

  const res = await calendar.events.list({
    calendarId: CALENDAR_ID,
    timeMin,
    timeMax,
    singleEvents: true,
    orderBy: 'startTime',
  });

  const events = res.data.items || [];

  return {
    available: events.length === 0,
    existingEvents: events.map((e) => ({
      summary: e.summary,
      start: e.start.dateTime || e.start.date,
      end: e.end.dateTime || e.end.date,
    })),
  };
}

// Creates a booking as an all-day calendar event.
// date format: 'YYYY-MM-DD'
async function createBooking({ date, customerName, contactInfo, notes }) {
  const calendar = getCalendarClient();

  // All-day event for the given date. For hourly bookings (e.g. a
  // photography session with a specific time slot), swap this for
  // start/end with dateTime instead of date.
  const nextDay = new Date(`${date}T00:00:00`);
  nextDay.setDate(nextDay.getDate() + 1);
  const endDate = nextDay.toISOString().split('T')[0];

  const event = {
    summary: `Booking - ${customerName}`,
    description: `Contact: ${contactInfo}\nNotes: ${notes || 'none'}`,
    start: { date },
    end: { date: endDate },
  };

  const res = await calendar.events.insert({
    calendarId: CALENDAR_ID,
    requestBody: event,
  });

  return {
    success: true,
    eventId: res.data.id,
    eventLink: res.data.htmlLink,
  };
}

module.exports = { checkAvailability, createBooking };
