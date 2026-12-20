// Lambda entry point of untl-vision-v1: render one app preview for the hosted
// builder's visual review and return its screenshots and measurements.
import { renderPage } from "./render.mjs";

export const handler = async (event) => {
  const began = Date.now();
  try {
    const reply = await renderPage(event);
    // Request content (the app's HTML) stays out of the logs.
    console.log(JSON.stringify({ shots: reply.shots.length, ms: Date.now() - began }));
    return reply;
  } catch (e) {
    const message = String(e?.message || e).slice(0, 200);
    console.log(JSON.stringify({ error: message, ms: Date.now() - began }));
    return { error: message };
  }
};
