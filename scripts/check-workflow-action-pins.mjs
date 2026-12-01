import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/;

export function findMutableActionReferences(fileName, contents) {
  const violations = [];
  const nodes = [];

  yaml.load(contents, {
    filename: fileName,
    listener(event, state) {
      if (event === 'open') {
        nodes.push({ line: state.line + 1, children: [] });
        return;
      }

      const node = nodes.pop();
      node.value = state.result;

      if (state.kind === 'mapping') {
        // Mapping children alternate keys and values; retain the key's source line.
        for (let index = 0; index < node.children.length; index += 2) {
          const key = node.children[index];
          const reference = node.children[index + 1]?.value;
          if (key.value !== 'uses' || typeof reference !== 'string') {
            continue;
          }
          if (reference.startsWith('./') || reference.startsWith('docker://')) {
            continue;
          }

          const separator = reference.lastIndexOf('@');
          const revision = separator === -1 ? '' : reference.slice(separator + 1);
          if (!FULL_COMMIT_SHA.test(revision)) {
            violations.push(`${fileName}:${key.line}: ${reference}`);
          }
        }
      }

      nodes.at(-1)?.children.push(node);
    },
  });

  return violations;
}

export async function scanWorkflowDirectory(workflowDirectory, rootDirectory) {
  const workflowFiles = (await readdir(workflowDirectory))
    .filter((fileName) => /\.ya?ml$/.test(fileName))
    .sort();
  const violations = [];

  for (const fileName of workflowFiles) {
    const absolutePath = path.join(workflowDirectory, fileName);
    const displayPath = path.relative(rootDirectory, absolutePath);
    const contents = await readFile(absolutePath, 'utf8');
    violations.push(...findMutableActionReferences(displayPath, contents));
  }

  return violations;
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const repositoryRoot = path.resolve(path.dirname(scriptPath), '..');
  const violations = await scanWorkflowDirectory(
    path.join(repositoryRoot, '.github', 'workflows'),
    repositoryRoot,
  );

  if (violations.length > 0) {
    console.error('Mutable GitHub Action references found:');
    for (const violation of violations) {
      console.error(`- ${violation}`);
    }
    process.exitCode = 1;
  } else {
    console.log('All GitHub Actions are pinned to full commit SHAs.');
  }
}
