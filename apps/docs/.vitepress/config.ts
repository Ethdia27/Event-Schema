import { defineConfig } from 'vitepress';

const REPOSITORY = 'https://github.com/Ethdia27/Event-Schema';

export default defineConfig({
  title: 'EventSchema',
  description: 'Registry and governance for event schemas',
  lang: 'en',
  // For a project page on GitHub: DOCS_BASE=/Event-Schema/
  base: process.env.DOCS_BASE ?? '/',
  srcExclude: ['README.md'],
  // Addresses on the reader's own machine are part of the instructions.
  ignoreDeadLinks: 'localhostLinks',
  themeConfig: {
    nav: [
      { text: 'Guide', link: '/guide/getting-started' },
      { text: 'Integrations', link: '/integrations/' },
      { text: 'Operations', link: '/operations/deployment' },
      { text: 'Reference', link: '/reference/rest-api' },
      { text: 'Status', link: '/architecture/status' },
    ],
    sidebar: [
      {
        text: 'Basics',
        items: [
          { text: 'Getting started', link: '/guide/getting-started' },
          { text: 'Events, schemas and versions', link: '/guide/registry' },
          { text: 'Compatibility', link: '/guide/compatibility' },
          { text: 'Compatible does not mean safe', link: '/guide/behaviour' },
          { text: 'Services and impact', link: '/guide/architecture-intelligence' },
          { text: 'Governance', link: '/guide/governance' },
        ],
      },
      {
        text: 'Tools',
        items: [
          { text: 'Command line', link: '/guide/command-line' },
          { text: 'GitHub Action', link: '/guide/github-action' },
          { text: 'TypeScript SDK', link: '/guide/sdk' },
          { text: 'Validating events', link: '/guide/validation' },
          { text: 'Generating code', link: '/guide/code-generation' },
          { text: 'REST API', link: '/guide/rest-api' },
          { text: 'Dashboard', link: '/guide/dashboard' },
          { text: 'Engines as libraries', link: '/guide/embedding' },
        ],
      },
      {
        text: 'Integrations',
        items: [
          { text: 'Overview', link: '/integrations/' },
          { text: 'Kafka', link: '/integrations/kafka' },
          { text: 'RabbitMQ', link: '/integrations/rabbitmq' },
          { text: 'NATS', link: '/integrations/nats' },
          { text: 'EventBridge', link: '/integrations/eventbridge' },
          { text: 'Pub/Sub', link: '/integrations/pubsub' },
        ],
      },
      {
        text: 'Operations',
        items: [
          { text: 'Running a server', link: '/operations/deployment' },
          { text: 'Security', link: '/operations/security' },
          { text: 'Backup and recovery', link: '/operations/backup' },
          { text: 'Performance and limits', link: '/operations/performance' },
        ],
      },
      {
        text: 'Reference',
        items: [
          { text: 'REST API', link: '/reference/rest-api' },
          { text: 'Commands', link: '/reference/commands' },
          { text: 'Configuration', link: '/reference/configuration' },
          { text: 'Compatibility rules', link: '/reference/compatibility-rules' },
          { text: 'Governance policies', link: '/reference/policies' },
          { text: 'Roles', link: '/reference/roles' },
          { text: 'Errors', link: '/reference/errors' },
        ],
      },
      {
        text: 'Project',
        items: [
          { text: 'Architecture', link: '/architecture/overview' },
          { text: 'Status', link: '/architecture/status' },
          { text: 'Plan and risks', link: '/architecture/plan-and-risks' },
        ],
      },
    ],
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: REPOSITORY }],
    editLink: { pattern: `${REPOSITORY}/edit/main/apps/docs/:path` },
    footer: { message: 'Released under the MIT licence.' },
  },
});
