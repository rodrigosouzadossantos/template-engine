import fs from 'fs';
import path from 'path';

try {
  const root = process.env.INIT_CWD || process.cwd();
  const conf = JSON.parse(
    fs.readFileSync('build.config.json', 'utf8')
  );

  // Strict execution guards
  if (conf.buildDir && conf.buildDir !== 'undefined') {
    const target = path.resolve(root, conf.buildDir);

    // Prevent accidental root deletion
    if (target !== root && target !== path.resolve('/')) {
      fs.rmSync(target, { recursive: true, force: true });
      console.log(`✓ Cleared folder: ${conf.buildDir}`);
    }
  }
} catch (e) {
  // Silent fail if configuration is missing
}
