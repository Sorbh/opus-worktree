const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const pkg = require(path.join(__dirname, '..', 'package.json'));
const vsix = `${pkg.name}-${pkg.version}.vsix`;
const vsixPath = path.join(__dirname, '..', vsix);

if (!fs.existsSync(vsixPath)) {
  console.error(`VSIX not found: ${vsixPath}`);
  process.exit(1);
}

execSync(`code --install-extension "${vsixPath}" --force`, { stdio: 'inherit' });
console.log(`Installed ${vsix}`);
