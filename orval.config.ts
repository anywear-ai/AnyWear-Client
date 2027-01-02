import { defineConfig } from 'orval';

export default defineConfig({
  anywear: {
    input: './api/anywear_openapi.yaml',
    output: {
      mode: 'tags-split',
      target: 'src/api/endpoints',
      schemas: 'src/api/model',
      client: 'react-query',
      httpClient: 'axios',
      mock: false,
      override: {
        mutator: {
          path: './src/api/custom-instance.ts',
          name: 'customInstance',
        },
      },
    },
  },
  // The Agent contract is a separate published repository and a separate
  // transport boundary: its generated calls use plain fetch and no Service
  // customInstance or React Query hook. The native chat client and custom SSE
  // consumer stay hand-written; only the generated DTO shapes are adopted where
  // they are faithful. Orval 8.6.2 requires a target for a paths-bearing
  // project, so the generated endpoint code exists even while unused.
  anywearAgent: {
    input: './agent-api/anywear_agent_openapi.yaml',
    output: {
      mode: 'tags-split',
      target: 'src/api/agent/endpoints',
      schemas: 'src/api/agent/model',
      client: 'fetch',
      mock: false,
    },
  },
});
