import { defineConfig } from 'vitest/config'
import config from './vitest.config'

export default defineConfig({
    ...config,
    test: {
        ...config.test,
        include: ['tests/example/**/*.test.ts'],
        setupFiles: ['./tests/setup.ts'],
        hookTimeout: 30000,
        testTimeout: 15000,
    },
})
