import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    exclude: ['**/node_modules/**', 'tests/e2e/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'src/game/engine.ts',
        'src/game/bots.ts',
        'src/game/protocol.ts',
        'src/game/mqttTransport.ts',
        'src/game/localSession.ts',
        'src/domain.ts',
      ],
    },
  },
})
