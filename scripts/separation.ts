import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'

const root = process.cwd()
const pluginNames = new Map<string, string>()
if (existsSync('plugins')) {
  for (const dir of readdirSync('plugins')) {
    const file = join('plugins', dir, 'package.json')
    if (existsSync(file)) {
      const { name } = JSON.parse(readFileSync(file, 'utf8'))
      if (name) pluginNames.set(name, dir)
    }
  }
}

function plugin(path: string) {
  return path.split('/')[0] === 'plugins' ? path.split('/')[1] : undefined
}

function check(file: string, specifier: string) {
  const name = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/')
  const target = relative(root, resolve(file, '..', specifier)).split(sep).join('/')
  const owner = plugin(file)
  const dependency = pluginNames.get(name) ?? plugin(target)
  const ai = /(?:^|\/)(?:@openai\/codex(?:-sdk)?|@(?:earendil-works|mariozechner)\/pi-[\w-]+)(?:$|\/)/.test(specifier)
  if ((owner && dependency && owner !== dependency) || (ai && !file.startsWith('engines/ai/'))) {
    console.error(file, 'cannot import', specifier)
    process.exitCode = 1
  }
}

function scan(dir: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name).split(sep).join('/')
    if (entry.isDirectory()) {
      if (!['.git', 'node_modules', 'dist', 'out', 'coverage'].includes(entry.name)) scan(file)
    } else if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(file)) {
      const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
      function visit(node: ts.Node) {
        const target = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
          : ts.isExternalModuleReference(node) ? node.expression
          : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === 'require')) ? node.arguments[0]
          : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal
          : undefined
        if (target && ts.isStringLiteralLike(target)) check(file, target.text)
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
  }
}

scan('.')
if (!process.exitCode) console.log('Plugin and AI import boundaries passed.')
