import pkg from '../package.json' with { type: 'json' };

export const env = {
  backendPort: Number(process.env.AGENT_SHELL_BACKEND_PORT ?? 5181),
  frontendPort: Number(process.env.AGENT_SHELL_FRONTEND_PORT ?? 5180),
  version: pkg.version as string,
};
