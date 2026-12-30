// Finds interface text that is not in a language catalog, and catalog reads that
// would freeze the language of the page load. Usage:
//   node scripts/find-hardcoded-text.mjs [path under src …]
// Exceptions carry a comment on the same or the previous line:
//   // i18n-ignore: <reason>
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";

const web = fileURLToPath(new URL("../", import.meta.url));
const CATALOG_FILE = /(^|\/)([a-z]\w*S|s)trings\.ts$/;
const CATALOG_IMPORT = /(^|\/)([a-z]\w*S|s)trings$/;

/** Props and object keys whose text reaches the screen or a screen reader. */
const VISIBLE_NAME = /^(aria-(label|description|roledescription|valuetext)|alt|ariaLabel|caption|description|empty|eyebrow|heading|hint|label|linkLabel|message|placeholder|subtitle|text|title|tooltip)$/;
const GERMAN = /[äöüÄÖÜß„]|(?<![\w-])(der|das|dem|den|und|oder|nicht|kein|keine|keinen|wird|werden|wurde|ist|sind|dein|deine|deinen|deiner|dich|dir|ein|eine|einen|einer|mit|auf|aus|vom|zum|zur|noch|schon|bitte|fehler|titel|abspielen|laden|lädt|geladen|gespeichert|entfernen|entfernt|erneut|versuchen|warteschlange|songtext|songtexte|wiedergabe|wiedergaben|fehlgeschlagen|unbekannt|unbekannter|ungültig|abbrechen|schließen|speichern|suche|suchen|konto|heute|gestern|tage|tagen|stunden|minuten|sekunden|alle|keins|weiter|fertig|bereit|wartet|abgebrochen)(?![\w-])/i;
/** Names and units that read the same in both languages. */
const NEUTRAL = /\b(LoggeRythm|Logge|Rythm|Deezer|Spotify|Google|Android|Last\.fm|YouTube|GitHub|Groq|Whisper|Passkeys?|APK|ARL|MP3|FLAC|AAC|QR|URL|HTTP|API|KI|AI|DJ|BPM|LUFS|dB|kbps|kbit\/s|kHz|Hz|[KMGT]B|ms|px)\b/g;
const hasWords = (text) => /\p{L}{2,}/u.test(text.replace(NEUTRAL, "").replace(/&[a-z]+;/g, ""));

function filesUnder(target) {
  if (statSync(target).isFile()) return [target];
  return readdirSync(target, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(target, entry.name);
    return entry.isDirectory() ? filesUnder(full) : /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

export function findHardcodedText(source, fileName) {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = source.split("\n");
  const findings = [];
  const catalogs = new Set();

  const report = (node, kind, text) => {
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
    if (/i18n-ignore: \S/.test(lines[line]) || /i18n-ignore: \S/.test(lines[line - 1] ?? "")) return;
    findings.push({ file: fileName, line: line + 1, kind, text: text.replace(/\s+/g, " ").trim().slice(0, 100) });
  };

  /** Is this literal the value of a visible prop, a visible key or a JSX child? */
  const isVisible = (node) => {
    let child = node;
    for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
      if (ts.isConditionalExpression(parent)) {
        if (parent.condition === child) return false;
      } else if (ts.isBinaryExpression(parent)) {
        const operator = parent.operatorToken.kind;
        const joins = operator === ts.SyntaxKind.PlusToken || operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken;
        if (!joins && !(operator === ts.SyntaxKind.AmpersandAmpersandToken && parent.right === child)) return false;
      } else if (ts.isJsxExpression(parent)) {
        if (!ts.isJsxAttribute(parent.parent)) return true;
      } else if (ts.isJsxAttribute(parent)) {
        return VISIBLE_NAME.test(parent.name.getText(file));
      } else if (ts.isPropertyAssignment(parent)) {
        return parent.initializer === child && VISIBLE_NAME.test(parent.name.getText(file).replace(/["']/g, ""));
      } else if (!ts.isParenthesizedExpression(parent) && !ts.isTemplateSpan(parent) && !ts.isTemplateExpression(parent)) {
        return false;
      }
    }
    return false;
  };

  const inConsoleCall = (node) => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isCallExpression(parent) && /^console\./.test(parent.expression.getText(file))) return true;
      if (ts.isStatement(parent)) return false;
    }
    return false;
  };
  const runsAtImport = (node) => {
    for (let parent = node.parent; parent; parent = parent.parent) if (ts.isFunctionLike(parent)) return false;
    return true;
  };

  const visit = (node) => {
    if (ts.isTypeNode(node)) return;
    if (ts.isImportDeclaration(node)) {
      if (CATALOG_IMPORT.test(node.moduleSpecifier.text) && node.importClause && !node.importClause.isTypeOnly) {
        const bindings = node.importClause.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) bindings.elements.forEach((element) => catalogs.add(element.name.text));
      }
      return;
    }
    if (ts.isJsxText(node)) {
      if (hasWords(node.text)) report(node, "text", node.text);
      return;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      if (/^de(-DE)?$/.test(node.text) && (ts.isNewExpression(node.parent) || ts.isCallExpression(node.parent)) && node.parent.arguments?.includes(node)) {
        report(node, "locale", node.parent.getText(file));
      } else if (!inConsoleCall(node) && (GERMAN.test(node.text) || (hasWords(node.text) && isVisible(node)))) {
        report(node, "text", node.text);
      }
    }
    if (ts.isPropertyAccessExpression(node) && /^toLocale(Date|Time)?String$/.test(node.name.text)) report(node, "locale", node.getText(file));
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && ts.isIdentifier(node.expression) && catalogs.has(node.expression.text) && runsAtImport(node)) {
      report(node, "frozen", node.getText(file));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return findings;
}

export function findInTree(targets = ["."]) {
  const src = path.join(web, "src");
  const files = [...new Set(targets.flatMap((target) => filesUnder(path.resolve(src, target))))];
  return files
    .filter((file) => !CATALOG_FILE.test(file))
    .flatMap((file) => findHardcodedText(readFileSync(file, "utf8"), path.relative(web, file)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const summary = process.argv.includes("--summary");
  const targets = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
  const findings = findInTree(targets.length ? targets : undefined);
  if (summary) {
    const counts = new Map();
    for (const { file } of findings) {
      const key = file.split("/").slice(1, file.startsWith("src/lib/") || file.startsWith("src/components/") || file.startsWith("src/app/") ? 3 : 2).join("/");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [key, count] of [...counts].sort((a, b) => b[1] - a[1])) console.log(String(count).padStart(5), key);
  } else {
    for (const { file, line, kind, text } of findings) console.log(`${file}:${line} [${kind}] ${text}`);
  }
  console.log(`${findings.length} finding(s)`);
  process.exitCode = findings.length ? 1 : 0;
}
