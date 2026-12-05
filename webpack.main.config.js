const path = require('path')

const output = {
  path: path.resolve(__dirname, 'app-build/main'),
  filename: '[name].js'
}

const rules = [
  {
    test: /\.js$/,
    exclude: /node_modules/,
    use: {
      loader: 'babel-loader',
      options: {
        presets: ['@babel/preset-env']
      }
    }
  }
]

const resolve = {
  extensions: ['.js', '.json']
}

// Two bundles: the main process, and the window's preload script
module.exports = [
  {
    name: 'main',
    entry: { main: './src/main/main.js' },
    target: 'electron-main',
    output,
    module: { rules },
    resolve,
    node: {
      __dirname: false,
      __filename: false
    },
    externals: {
      'electron-store': 'commonjs electron-store',
      'electron-log': 'commonjs electron-log'
    }
  },
  {
    // Runs sandboxed: it may only require 'electron', so everything else it
    // imports (the IPC channel lists) is bundled in
    name: 'preload',
    entry: { preload: './src/main/preload.js' },
    target: 'electron-preload',
    // No eval-based source maps in development: keep it plain code
    devtool: false,
    output,
    module: { rules },
    resolve
  }
]
