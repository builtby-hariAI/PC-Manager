// Built by Hari - MIT License
'use strict';
// `PC Manager.exe --setup-sensors`: the same trusted elevation flow as the "Turn on detailed sensors" card (one Windows prompt), with no window.
// The USB launcher runs it after installing. Exit code: 0 sensors are on (or already were), 1223 the person declined the prompt (Windows ERROR_CANCELLED, which the USB launcher reads as "declined"), 1 anything else.
// Everything is injected (the sensor-setup service, a printer) so tests never raise a prompt. No Electron import here.
const SWITCH = '--setup-sensors';
const EXIT = Object.freeze({ ok: 0, error: 1, declined: 1223 });

const hasSwitch = (argv) => Array.isArray(argv) && argv.includes(SWITCH);

/** Run the flow. svc = electron/api/sensor-setup create()/defaults(); print(line) writes a line for the launcher. Resolves to the exit code. */
async function run({ svc, print = () => {} }) {
  try {
    const before = await svc.status();
    if (before.supported === false) { print('Detailed sensors are for Windows.'); return EXIT.error; }
    if (before.mode === null && before.sensorsAvailable) { print('Detailed sensors are already on.'); return EXIT.ok; }
    if (before.taskInstalled && before.sensorsAvailable) { print('Detailed sensors are already on.'); return EXIT.ok; }
    const started = await svc.act('install');
    if (started && started.ok === false) { print((started.message || 'Could not start.') + ''); return EXIT.error; }
    await svc.whenIdle();
    const s = svc._state ? svc._state() : { state: 'failed', message: '' };
    print(s.message || s.state);
    if (s.state === 'done' || s.state === 'partial') return EXIT.ok;
    if (s.state === 'declined') return EXIT.declined;
    return EXIT.error;
  } catch (e) {
    print('Detailed sensors could not be set up: ' + (e && e.message ? e.message : 'unknown error'));
    return EXIT.error;
  }
}

module.exports = { SWITCH, EXIT, hasSwitch, run };
