// Server action for the seat booking skill. Runs on the host, once per untl.run call.
// Pure function: no network, timers, dates or randomness. The host stores the returned state.
function handle(input, state, data, links) {
  var s = state && typeof state === "object" ? state : {};
  var sessions = Array.isArray(s.sessions) ? s.sessions : [];
  var bookings = Array.isArray(s.bookings) ? s.bookings : [];
  var MAX_SEATS = 500;

  function reply(output) {
    return {
      state: { title: s.title || "", sessions: sessions, bookings: bookings },
      output: output,
    };
  }
  function fail(reason) {
    return reply({ ok: false, reason: reason });
  }
  function text(value, max) {
    return String(value == null ? "" : value)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  }
  function find(id) {
    for (var i = 0; i < sessions.length; i++)
      if (sessions[i].id === id) return sessions[i];
    return null;
  }
  function taken(id) {
    var n = 0;
    for (var i = 0; i < bookings.length; i++) if (bookings[i].session === id) n++;
    return n;
  }
  var type = input && input.type;

  // Only the author controls capacity. Keep these in sync with the preview.
  var schedule = [
    { id: "morning", label: "Morning workshop", time: "Thursday, 10:00", seats: 12 },
    { id: "afternoon", label: "Afternoon workshop", time: "Thursday, 14:00", seats: 12 },
    { id: "evening", label: "Evening demo", time: "Thursday, 18:00", seats: 30 },
  ];
  if (type === "setup") {
    if (sessions.length) return reply({ ok: true });
    var list = schedule;
    var total = 0;
    var next = [];
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var item = list[i] || {};
      var id = text(item.id, 24).toLowerCase();
      var seats = Math.floor(Number(item.seats));
      if (!/^[a-z0-9-]+$/.test(id) || seen[id]) continue;
      if (!(seats >= 1) || total + seats > MAX_SEATS) continue;
      total += seats;
      seen[id] = true;
      next.push({
        id: id,
        label: text(item.label, 80) || id,
        time: text(item.time, 60),
        seats: seats,
      });
    }
    sessions = next;
    s.title = "Workshop sign-up";
    if (!sessions.length) return fail("Add at least one session with seats.");
    return reply({ ok: true });
  }

  if (type === "book") {
    var name = text(input.name, 80);
    var code = text(input._untlProof, 64);
    var session = find(text(input.session, 24));
    if (!session) return fail("That session is not available.");
    if (name.length < 2 || name.length > 60)
      return fail("Enter your name, 2 to 60 characters.");
    if (!/^[a-f0-9]{64}$/.test(code))
      return fail("Reload the page and try again.");
    for (var j = 0; j < bookings.length; j++) {
      var b = bookings[j];
      if (b.session === session.id && b.name.toLowerCase() === name.toLowerCase())
        return fail(name + " already has a seat in " + session.label + ".");
    }
    var used = taken(session.id);
    if (used >= session.seats)
      return reply({ ok: false, full: true, reason: session.label + " is full." });
    bookings = bookings.concat([
      { session: session.id, name: name, key: code },
    ]);
    return reply({
      ok: true,
      seat: used + 1,
      left: session.seats - used - 1,
      session: session.label,
    });
  }

  if (type === "cancel") {
    var target = find(text(input.session, 24));
    var key = text(input._untlProof,64);
    var kept = [];
    var removed = false;
    for (var k = 0; k < bookings.length; k++) {
      if (!removed && target && bookings[k].session === target.id && bookings[k].key === key) {
        removed = true;
        continue;
      }
      kept.push(bookings[k]);
    }
    if (!removed) return fail("No booking matches that session and code.");
    bookings = kept;
    return reply({ ok: true });
  }

  return fail("Unknown action.");
}
