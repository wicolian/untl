'use strict';

const { createHash } = require('node:crypto');

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const plain = value => {
  if (!object(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function canonical(value, schema) {
  if (value === null) return schema ? 'null' : null;
  if (Array.isArray(value)) {
    if (schema) return [...new Set(value.map(item => JSON.stringify(canonical(item, true))))].sort().map(item => JSON.parse(item));
    return value.map(item => canonical(item, false));
  }
  if (typeof value === 'object') {
    const result = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      result[key] = canonical(value[key], schema);
    }
    return result;
  }
  return schema ? typeof value : value;
}

function step(output, state) {
  return {
    schema: digest(canonical({ output, state }, true)),
    hash: digest(canonical({ output, state }, false)),
  };
}

async function rehearse(event, env) {
  const { check, Failure, deployment, preflight, update, encodeState, clock } = env;
  const invalid = message => new Failure(422, message);
  const fail = (valid, message) => {
    if (!valid) throw invalid(message);
  };
  try {
    check(object(event) && object(event.app));
    const app = event.app;
    const assigned = Object.hasOwn(app, 'assignments');
    const index = event.index;
    check(Number.isSafeInteger(index) && index >= 0);
    if (assigned) {
      check(Array.isArray(app.assignments) && index < app.assignments.length);
    } else {
      check(index === 0);
    }
    const inputs = event.inputs;
    check(Array.isArray(inputs) && inputs.length <= 3 && inputs.every(input =>
      plain(input) && Buffer.byteLength(JSON.stringify(input)) < 32_768));

    if (event.expected) check(Array.isArray(event.expected) && event.expected.length === inputs.length);
    const now = clock();
    const prepared = deployment(app, now);
    const slot = assigned ? app.assignments[index] : null;
    if (slot) {
      check(object(slot) && Number.isSafeInteger(slot.deadline) && slot.deadline > now,
        410, 'This assignment has ended.');
    }
    const { snapshot } = prepared;
    const archive = assigned ? JSON.parse(prepared.state) : null;
    let state = assigned ? archive.assignments[index].state : JSON.parse(prepared.state);
    const deployed = JSON.parse(snapshot);
    const { data, links } = slot ? deployed.projections[slot.id] : app;
    const { server } = app;
    check(!inputs.length || server.length > 0);
    if (!inputs.length && server) {
      try {
        await preflight(server);
      } catch {
        throw invalid('The server action must define a valid handle function.');
      }
    }

    let output = null;
    const steps = [];
    for (const input of inputs) {
      let result;
      try {
        result = await update("rehearsal", null, server, { input }, state, data, links, true);
      } catch {
        throw invalid('The app could not complete this action.');
      }
      fail(object(result), 'The app could not complete this action.');
      output = result.output;
      fail(plain(output), 'The action output must be an object.');
      fail(output.ok !== false, 'The app reported failed verification.');
      state = result.state;
      fail(plain(state), "The action state must be an object.");
      if (assigned) archive.assignments[index].state = state;
      try {
        encodeState(assigned ? archive : state, snapshot);
      } catch {
        throw invalid('The rehearsal state is invalid or too large.');
      }
      const checked = step(output, state);
      if (event.expected) {
        check(event.expected[steps.length]?.schema === checked.schema, 409, 'The result shape changed.');
        check(event.expected[steps.length]?.hash === checked.hash, 409, 'The result changed.');
      }
      steps.push(checked);
    }
    check(prepared.deadline > clock(), 410, 'This app has closed.');
    if (slot) check(slot.deadline > clock(), 410, 'This assignment has ended.');
    return { state, output, steps };
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw invalid('The rehearsal could not be completed.');
  }
}

module.exports = { rehearse };
