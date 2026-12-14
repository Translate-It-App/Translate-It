export function createRunLifecycle({ button, status, output }) {
  let running = false;

  return async execute => {
    if (running) return;
    running = true;
    button.disabled = true;
    delete globalThis.bilingualDirectionCapture;
    status.textContent = 'Running';
    output.textContent = '';

    try {
      globalThis.bilingualDirectionCapture = await execute();
      status.textContent = 'Complete';
    } catch (error) {
      status.textContent = `Benchmark failed: ${error}`;
      output.textContent = String(error);
    } finally {
      running = false;
      button.disabled = false;
    }
  };
}
