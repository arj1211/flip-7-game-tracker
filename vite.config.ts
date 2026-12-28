import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Relative base so the built site works from a GitHub Pages project path
// (https://<user>.github.io/flip-7-game-tracker/) as well as a domain root.
export default defineConfig({
  base: './',
  plugins: [react()],
})
