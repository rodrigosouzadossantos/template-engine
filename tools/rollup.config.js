import swc from '@rollup/plugin-swc';
import resolve from '@rollup/plugin-node-resolve';
import terser from '@rollup/plugin-terser';
import copy from 'rollup-plugin-copy';
import postcss from 'rollup-plugin-postcss';
import cssnano from 'cssnano';
import { minify } from 'html-minifier-terser';
import { globSync } from 'glob';
import pc from 'picocolors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';

const rootDir = process.env.INIT_CWD || process.cwd();

const srcDir = path.dirname(
  fileURLToPath(import.meta.url)
);

const configPath = path.join(srcDir, 'build.config.json');
const {
  buildDir: rawBuildDir,
  srcDirs,
  protectedTags
} = JSON.parse(
  fs.readFileSync(configPath, 'utf8')
);

const buildDir = path.join(rootDir, rawBuildDir)

const scriptFiles = globSync(
  srcDirs.map((dir) => path.join(rootDir, dir, '*.{js,ts}'))
);
const styleFiles = globSync(
  srcDirs.map((dir) => path.join(rootDir, dir, '*.css'))
);
const copyTargets = srcDirs.map((dir) => ({
  src: path.join(rootDir, dir, '!(*.js|*.ts|*.css)'),
  dest: path.join(buildDir, dir)
}));

const ignoreFragmentsPatterns = protectedTags.map(
  (tag) =>
    new RegExp(
      `<${tag}[\\s\\S]*?>[\\s\\S]*?<\\/${tag}>`,
      'gi'
    )
);

function minifyHtmlPlugin() {
  return {
    name: 'custom-html-minifier',
    async closeBundle() {
      console.log(
        `\n${pc.cyan('--- Optimizing HTML & Inline CSS ---')}`
      );
      const htmlFiles = globSync(
        srcDirs.map((d) => path.join(buildDir, d, '*.html'))
      );

      for (const file of htmlFiles) {
        const raw = fs.readFileSync(file, 'utf8');
        const optimized = await minify(raw, {
          collapseWhitespace: true,
          removeComments: true,
          minifyCSS: true,
          minifyJS: true,
          ignoreCustomFragments:
            ignoreFragmentsPatterns
        });
        fs.writeFileSync(file, optimized, 'utf8');
        console.log(
          `${pc.green('✓')} ${pc.dim(file)} optimized`
        );
      }
    }
  };
}

function cleanJunkFilesPlugin() {
  return {
    name: 'garbage-cleaner',
    closeBundle() {
      const junkFile = path.join(
        buildDir,
        '/.css-junk.js'
      );
      if (fs.existsSync(junkFile)) {
        fs.unlinkSync(junkFile);
      }
    }
  };
}

const configs = [];

styleFiles.forEach((file) => {
  const relPath = path.relative(rootDir, file);
  const folder = path.dirname(relPath);
  const baseName = path.basename(
    file,
    path.extname(file)
  );

  configs.push({
    input: file,
    plugins: [
      postcss({
        extract: path.resolve(
          buildDir,
          folder,
          `${baseName}.css`
        ),
        minimize: true,
        sourceMap: true,
        plugins: [cssnano()]
      })
    ],
    output: {
      file: path.join(
        buildDir,
        '.css-junk.js'
      ),
      format: 'es'
    }
  });
});

scriptFiles.forEach((file) => {
  const relPath = path.relative(rootDir, file);
  const folder = path.dirname(relPath);
  const baseName = path.basename(
    file,
    path.extname(file)
  );

  configs.push({
    input: file,
    treeshake: false,
    output: {
      file: path.join(
        buildDir,
        folder,
        `${baseName}.js`
      ),
      format: 'iife',
      sourcemap: true
    },
    plugins: [
      resolve(),
      swc({
        jsc: {
          parser: {
            syntax: 'typescript',
            tsx: false
          },
          target: 'es2022'
        },
        sourceMaps: true
      }),
      terser({
        toplevel: false,
        compress: {
          keep_fnames: true,
          unused: false,
          dead_code: false,
          passes: 1
        },
        mangle: {
          keep_fnames: true,
          toplevel: false
        }
      })
    ]
  });
});

if (configs.length > 0) {
  configs[0].plugins.unshift(
    copy({
      targets: copyTargets
    })
  );

  const processingPipeline = [
    minifyHtmlPlugin(),
    cleanJunkFilesPlugin()
  ];

  configs[configs.length - 1].plugins.push(
    ...processingPipeline
  );
}

export default configs;
