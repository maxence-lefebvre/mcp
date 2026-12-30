/**
 * Several Streamable HTTP endpoints in one application, one `forRoot()` each: their own tools, audience and protected
 * resource metadata, and one owner of the root metadata location.
 */
import { Injectable, Module, type INestApplication } from '@nestjs/common';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { McpModule, Tool, type McpTokenVerifier } from '../lib/index.js';
import { adapters, createApp, urlOf } from './support/adapters.js';
import { legacyRequest, messageOf } from './support/raw.js';

const ISSUER = 'https://auth.example.com';
const FULL = 'https://api.example.com/mcp';
const COMPACT = 'https://api.example.com/mcp/compact';

@Injectable()
class Tools {
  @Tool({ description: 'full only' })
  full() {
    return 'full';
  }

  @Tool({ description: 'compact only' })
  compact() {
    return 'compact';
  }
}

@Injectable()
class Verifier implements McpTokenVerifier {
  async verifyAccessToken(token: string): Promise<AuthInfo | null> {
    const resource = token === 'full' ? FULL : token === 'compact' ? COMPACT : undefined;
    return resource
      ? {
          token,
          clientId: 'c',
          scopes: [],
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
          resource: new URL(resource),
        }
      : null;
  }
}

const endpoint = (path: string, resource: string, tool: string, rootMetadata?: boolean) =>
  McpModule.forRoot({
    name: path,
    version: '1.0.0',
    path,
    auth: {
      verifier: Verifier,
      resource,
      authorizationServers: [ISSUER],
      rootMetadata,
    },
    filter: ({ tools }) => ({ tools: tools.filter((t) => t.name === tool) }),
  });

@Module({
  imports: [endpoint('mcp', FULL, 'full'), endpoint('mcp/compact', COMPACT, 'compact')],
  providers: [Tools],
})
class TwoEndpointsModule {}

@Module({
  imports: [endpoint('mcp', FULL, 'full', false), endpoint('mcp/compact', COMPACT, 'compact', false)],
  providers: [Tools],
})
class NoRootMetadataModule {}

async function metadataOf(app: INestApplication, path: string) {
  const response = await fetch(await urlOf(app, path));
  return response.status === 200 ? ((await response.json()) as { resource: string }).resource : response.status;
}

describe.each(adapters.map((adapter) => adapter.name))('two endpoints on %s', (adapter) => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp(adapter, TwoEndpointsModule);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('lists each endpoint its own tools', async () => {
    const full = await messageOf(
      await legacyRequest(await urlOf(app, '/mcp'), 'tools/list', {}, { authorization: 'Bearer full' }),
    );
    const compact = await messageOf(
      await legacyRequest(await urlOf(app, '/mcp/compact'), 'tools/list', {}, { authorization: 'Bearer compact' }),
    );
    expect([
      full.result.tools.map((tool: { name: string }) => tool.name),
      compact.result.tools.map((tool: { name: string }) => tool.name),
    ]).toEqual([['full'], ['compact']]);
  });

  it("refuses one endpoint's token on the other", async () => {
    const response = await legacyRequest(
      await urlOf(app, '/mcp/compact'),
      'tools/list',
      {},
      { authorization: 'Bearer full' },
    );
    expect(response.status).toBe(401);
  });

  it("serves each path-aware metadata document, and the first endpoint's at the root location", async () => {
    const paths = [
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource/mcp/compact',
      '/.well-known/oauth-protected-resource',
    ];
    expect(await Promise.all(paths.map((path) => metadataOf(app, path)))).toEqual([FULL, COMPACT, FULL]);
  });
});

describe.each(adapters.map((adapter) => adapter.name))('rootMetadata: false on %s', (adapter) => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp(adapter, NoRootMetadataModule);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('serves nothing at the root location', async () => {
    expect(await metadataOf(app, '/.well-known/oauth-protected-resource')).toBe(404);
    expect(await metadataOf(app, '/.well-known/oauth-protected-resource/mcp')).toBe(FULL);
  });
});
