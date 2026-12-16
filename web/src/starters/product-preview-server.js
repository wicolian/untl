// Every viewer receives the shared state. Store only the explicit rating and note.
function handle(input, state, data, links) {
  function fail(error) {
    return { state: state, output: { ok: false, error: error } };
  }

  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some(function (key) {
      return key !== "rating" && key !== "note";
    }) ||
    (input.rating !== "useful" && input.rating !== "needs_work")
  ) {
    return fail("Choose Useful or Needs work.");
  }
  if (input.note !== undefined && typeof input.note !== "string") {
    return fail("Enter a note or leave it blank.");
  }
  var note = input.note || "";
  if (note.length > 200) return fail("Keep your note to 200 characters.");
  // Exclude control characters and unpaired surrogates to bound the JSON size.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]/u.test(note)) {
    return fail("Remove special control characters from your note.");
  }

  var feedback = state.feedback || [];
  if (!Array.isArray(feedback) || feedback.length >= 60) {
    return fail("This preview is full. Please tell the person who shared it.");
  }
  return {
    state: {
      feedback: feedback.concat([{ rating: input.rating, note: note.trim() }]),
    },
    output: { ok: true },
  };
}
