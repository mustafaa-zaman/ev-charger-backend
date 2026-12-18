'use strict';

// Lockfile-only evidence generator. It neither installs packages nor runs hooks.
// npm 11.21.3's sbom --omit=dev uses :not(.dev), which also excludes shared
// production packages reached through a development ancestor. Use Arborist's
// production classification instead, then independently validate the lock graph.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const [projectArg, npmRootArg, outputArg, validationArg] = process.argv.slice(2);
assert(projectArg && npmRootArg && outputArg && validationArg,
  'Usage: node generate-runtime-sbom.cjs <project> <installed-npm-root> <sbom-output> <validation-output>');
const project = path.resolve(projectArg);
const npmRoot = path.resolve(npmRootArg);
const output = path.resolve(outputArg);
const validationOutput = path.resolve(validationArg);
const sourceCommit = 'ec53e52418d7b0d2ac11ec44a7d1e1bb90a115c5';
const expectedHashes = {
  'package.json': '56b84734d6b46eeaa14d43d4df686f335cd57226e9923e1f276140945475d2f7',
  'package-lock.json': '0dd19ac1bfc45ea1c4b83ba28a80d4cedd864a2ff88bf98fc4479230538e6e3e',
};
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const manifestBytes = fs.readFileSync(path.join(project, 'package.json'));
const lockBytes = fs.readFileSync(path.join(project, 'package-lock.json'));
assert.equal(sha256(manifestBytes), expectedHashes['package.json']);
assert.equal(sha256(lockBytes), expectedHashes['package-lock.json']);
const manifest = JSON.parse(manifestBytes);
const lock = JSON.parse(lockBytes);
assert.equal(lock.lockfileVersion, 3);
assert.equal(lock.packages[''].name, manifest.name);
assert.equal(lock.packages[''].version, manifest.version);
assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
assert(Object.values(lock.packages).every(pkg => !pkg.link), 'Linked workspaces require a separate resolver');

const npmVersion = require(path.join(npmRoot, 'package.json')).version;
const arboristVersion = require(path.join(npmRoot, 'node_modules/@npmcli/arborist/package.json')).version;
const Arborist = require(path.join(npmRoot, 'node_modules/@npmcli/arborist'));
const { cyclonedxOutput } = require(path.join(npmRoot, 'lib/utils/sbom-cyclonedx.js'));

// Independent lockfile resolver: resolve each name from the package's nearest
// node_modules location, without Arborist flags or npm dependency selectors.
function resolveLocked(from, name) {
  let directory = from;
  for (;;) {
    if (path.posix.basename(directory) !== 'node_modules') {
      const candidate = `${directory ? `${directory}/` : ''}node_modules/${name}`;
      if (lock.packages[candidate]) return candidate;
    }
    if (!directory || directory === '.') return undefined;
    directory = path.posix.dirname(directory);
    if (directory === '.') directory = '';
  }
}

function lockedEdges(location) {
  const pkg = lock.packages[location];
  const result = new Map();
  for (const [name, spec] of Object.entries(pkg.peerDependencies || {})) {
    result.set(name, {
      name, spec,
      type: pkg.peerDependenciesMeta?.[name]?.optional ? 'peerOptional' : 'peer',
    });
  }
  for (const [name, spec] of Object.entries(pkg.dependencies || {})) {
    result.set(name, { name, spec, type: 'prod' });
  }
  for (const [name, spec] of Object.entries(pkg.optionalDependencies || {})) {
    result.set(name, { name, spec, type: 'optional' });
  }
  return [...result.values()].map(edge => ({ ...edge, to: resolveLocked(location, edge.name) }));
}

function packageName(location) {
  return location ? location.slice(location.lastIndexOf('node_modules/') + 13) : manifest.name;
}
const lockedId = location => `${packageName(location)}@${lock.packages[location].version}`;
const nodeId = node => `${node.packageName}@${node.version}`;
const sorted = items => [...items].sort();
function sameSet(actual, expected, label) {
  assert.deepEqual(sorted(new Set(actual)), sorted(new Set(expected)), label);
}
function expectedPurl(name, version) {
  const [scope, scopedName] = name.startsWith('@') ? name.split('/') : [undefined, name];
  return `pkg:npm/${scope ? `${encodeURIComponent(scope)}/` : ''}${encodeURIComponent(scopedName)}@${encodeURIComponent(version)}`;
}

async function main() {
  const tree = await new Arborist({ path: project, offline: true, ignoreScripts: true }).loadVirtual();
  const nodes = await tree.querySelectorAll(':root,:root *:is(.prod)');
  const inventoryRuntime = [...tree.inventory.values()].filter(node => !node.dev);
  sameSet(nodes.map(node => node.location), inventoryRuntime.map(node => node.location), 'Production selector versus flags');

  const closure = new Set(['']);
  const pending = [''];
  const absentOptional = [];
  const independentEdges = new Map();
  while (pending.length) {
    const location = pending.pop();
    const edges = lockedEdges(location);
    independentEdges.set(location, edges);
    for (const edge of edges) {
      if (edge.to === undefined) {
        assert(['optional', 'peerOptional'].includes(edge.type), `Missing required dependency ${location} -> ${edge.name}`);
        absentOptional.push({ from: lockedId(location), name: edge.name, type: edge.type });
        continue;
      }
      if (!closure.has(edge.to)) {
        closure.add(edge.to);
        pending.push(edge.to);
      }
    }
  }
  sameSet(nodes.map(node => node.location), closure, 'Arborist production set versus independent lock closure');

  const arboristGraph = new Map();
  const expectedGraph = new Map();
  for (const node of nodes) {
    const id = nodeId(node);
    assert.equal(node.version, lock.packages[node.location].version);
    assert.equal(node.packageName, packageName(node.location));
    if (!arboristGraph.has(id)) arboristGraph.set(id, new Set());
    if (!expectedGraph.has(id)) expectedGraph.set(id, new Set());
    const actualEdges = [...node.edgesOut.values()].filter(edge => edge.type !== 'dev');
    const independent = independentEdges.get(node.location);
    sameSet(actualEdges.map(edge => edge.name), independent.map(edge => edge.name), `Edge names for ${node.location}`);
    for (const edge of actualEdges) {
      const locked = independent.find(item => item.name === edge.name);
      assert.equal(edge.type, locked.type, `Edge type for ${node.location}/${edge.name}`);
      assert.equal(edge.to?.location, locked.to, `Edge resolution for ${node.location}/${edge.name}`);
      assert(!edge.invalid, `Invalid locked dependency ${id} -> ${edge.name}`);
      if (!edge.to) {
        assert(['optional', 'peerOptional'].includes(edge.type));
        continue;
      }
      assert(closure.has(edge.to.location));
      arboristGraph.get(id).add(nodeId(edge.to));
    }
    for (const edge of independent) {
      if (edge.to !== undefined) expectedGraph.get(id).add(lockedId(edge.to));
    }
  }
  for (const [id, edges] of arboristGraph) sameSet(edges, expectedGraph.get(id), `Independent graph for ${id}`);

  const bom = cyclonedxOutput({
    npm: { version: npmVersion },
    nodes: nodes.sort((a, b) => a.location.localeCompare(b.location, 'en')),
    packageType: 'application',
    packageLockOnly: true,
  });
  // npm normally derives the root display name from the checkout directory.
  // Keep artifact identity tied to the verified manifest instead.
  bom.metadata.component.name = manifest.name;
  bom.metadata.tools.push({ vendor: 'ev-charger-backend', name: 'locked-runtime-sbom', version: '1.0.0' });
  bom.metadata.properties = [
    { name: 'ev-charger-backend:sbom:source-commit', value: sourceCommit },
    { name: 'ev-charger-backend:sbom:package-json-sha256', value: expectedHashes['package.json'] },
    { name: 'ev-charger-backend:sbom:package-lock-json-sha256', value: expectedHashes['package-lock.json'] },
    { name: 'ev-charger-backend:sbom:generator-sha256', value: sha256(fs.readFileSync(__filename)) },
    { name: 'ev-charger-backend:sbom:selection', value: 'Arborist loadVirtual production nodes; independently verified non-dev lockfile dependency closure including resolved optional and peer dependencies' },
  ];
  // Build edges from Arborist's non-dev edges, unioning duplicate package/version
  // locations. Validate each against the separately resolved lock graph above.
  bom.dependencies = [...arboristGraph].sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([ref, edges]) => ({ ref, dependsOn: sorted(edges) }));

  const components = new Map(bom.components.map(component => [component['bom-ref'], component]));
  assert.equal(components.size, bom.components.length, 'Duplicate component refs');
  const rootId = lockedId('');
  sameSet(components.keys(), [...expectedGraph.keys()].filter(id => id !== rootId), 'Exact component closure');
  const graph = new Map(bom.dependencies.map(entry => [entry.ref, entry.dependsOn]));
  assert.equal(graph.size, bom.dependencies.length, 'Duplicate dependency refs');
  sameSet(graph.keys(), expectedGraph.keys(), 'Complete dependency entries');
  for (const [id, edges] of expectedGraph) sameSet(graph.get(id), edges, `Exported edges for ${id}`);
  for (const location of closure) {
    if (!location) continue;
    const component = components.get(lockedId(location));
    const pkg = lock.packages[location];
    const name = packageName(location);
    assert.equal(component.name, name, `Name for ${location}`);
    assert.equal(component.version, pkg.version, `Version for ${location}`);
    assert.equal(component.purl, expectedPurl(name, pkg.version), `PURL for ${location}`);
    if (pkg.integrity) {
      const token = pkg.integrity.split(/\s+/)[0];
      const split = token.indexOf('-');
      const algorithm = token.slice(0, split).toUpperCase().replace(/^SHA(\d+)$/, 'SHA-$1');
      const content = Buffer.from(token.slice(split + 1), 'base64').toString('hex');
      assert(component.hashes?.some(hash => hash.alg === algorithm && hash.content === content), `Integrity for ${location}`);
    }
    if (pkg.resolved) {
      assert(component.externalReferences?.some(reference => reference.type === 'distribution' && reference.url === pkg.resolved), `Distribution for ${location}`);
    }
  }
  const direct = Object.keys(manifest.dependencies).sort().map(name => {
    const location = resolveLocked('', name);
    assert(location);
    const id = lockedId(location);
    assert(components.has(id));
    assert(graph.get(rootId).includes(id));
    return { name, version: lock.packages[location].version, ref: id };
  });
  assert.equal(direct.length, 25);
  sameSet(graph.get(rootId), direct.map(dependency => dependency.ref), 'Exactly the 25 runtime root edges');
  assert(graph.get('glob@14.0.6').includes('minimatch@11.0.9'));
  assert.equal(sha256(fs.readFileSync(path.join(project, 'package.json'))), expectedHashes['package.json']);
  assert.equal(sha256(fs.readFileSync(path.join(project, 'package-lock.json'))), expectedHashes['package-lock.json']);
  const bytes = Buffer.from(`${JSON.stringify(bom, null, 2)}\n`);
  fs.writeFileSync(output, bytes);
  const validation = {
    status: 'PASS',
    sourceCommit,
    generatedAt: bom.metadata.timestamp,
    nodeVersion: process.version,
    npmVersion,
    arboristVersion,
    sourceHashes: expectedHashes,
    generatorSha256: sha256(fs.readFileSync(__filename)),
    outputSha256: sha256(bytes),
    bytes: bytes.length,
    directRuntimeDependencies: direct,
    lockfilePackagesIncludingRoot: Object.keys(lock.packages).length,
    runtimeLocationsIncludingRoot: closure.size,
    components: bom.components.length,
    dependencyEntriesIncludingRoot: bom.dependencies.length,
    dependencyEdges: bom.dependencies.reduce((sum, entry) => sum + entry.dependsOn.length, 0),
    scopedComponents: bom.components.filter(component => component.name.startsWith('@')).length,
    omittedDevOnlyLocations: Object.keys(lock.packages).length - closure.size,
    absentOptionalDependencies: absentOptional,
    checks: {
      exactSourceHashes: true,
      sourceManifestsUnchanged: true,
      independentLockClosureMatchesArboristProduction: true,
      allRequiredEdgesPresentAndValid: true,
      all25RootDependenciesPresent: true,
      exactComponentNamesVersionsPurlsAndIntegrity: true,
      allResolvedDependencyEdgesMatch: true,
      noDanglingOrDuplicateReferences: true,
      globToMinimatchPresent: true,
    },
    limitation: 'Pre-build lockfile inventory, not an observation of node_modules installed on the production host; no npm install, lifecycle scripts, vulnerability scan or production execution performed.',
  };
  fs.writeFileSync(validationOutput, `${JSON.stringify(validation, null, 2)}\n`);
  console.log(JSON.stringify(validation, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
