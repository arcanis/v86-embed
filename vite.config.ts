import {defineConfig} from 'vite';

// eslint-disable-next-line arca/no-default-export
export default defineConfig({
  base: `/v86-embed/`,
  build: {
    outDir: `dist`,
    assetsDir: `assets`,
  },
});
