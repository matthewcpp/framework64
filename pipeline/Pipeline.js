#!/usr/bin/env node

const runInDocker = require("./RunInDocker");
const Util = require("./Util");
const Environment = require("./Environment");
const Plugins = require("./Plugins");

const fse = require("fs-extra");
const path = require("path");
const tmp = require("tmp");
const { glMatrix } = require("gl-matrix");

/**
 * 
 * @param manifestFile the path to the asset manifest json file
 * @param assetDirectory the root path of the folder containing all assets
 * @param platform the platform that is currently being built
 * @param outputDirectory the output directory for this game's assets
 * @param pluginManifest the path pointing to the plugin manifest for this build
 * @param cacheDirectory directory for files that persist between pipeline runs, such as downloads. If not supplied, a
 *        temporary directory is used for the duration of the run.
 */
async function prepareAssets(manifestFile, assetDirectory, platform, outputDirectory, pluginManifest, cacheDirectory = null) {
    glMatrix.setMatrixArrayType(Array);

    platform = platform.toLowerCase();

    if (await runInDocker(manifestFile, assetDirectory, platform, outputDirectory, pluginManifest, cacheDirectory)) {
        return;
    }

    if (!fse.existsSync(manifestFile)) {
        throw new Error(`Manifest file does not exist: ${manifestFile}`);
    }

    // the output directory is emptied rather than removed, because it may be a bind mount when running in a container
    fse.emptyDirSync(outputDirectory);

    const plugins = loadPlugins(pluginManifest);

    // ensure that required asset folders are setup for downstream processors
    const assetIncludeDirectory = Util.assetIncludeDirectory(outputDirectory);
    fse.ensureDirSync(assetIncludeDirectory);

    const tempCacheDirectory = cacheDirectory ? null : tmp.dirSync({unsafeCleanup: true});

    if (cacheDirectory) {
        fse.ensureDirSync(cacheDirectory);
    }
    else {
        cacheDirectory = tempCacheDirectory.name;
    }

    try {
        await processPlatform(manifestFile, assetDirectory, platform, outputDirectory, plugins, cacheDirectory);
    }
    finally {
        if (tempCacheDirectory) {
            tempCacheDirectory.removeCallback();
        }
    }
}

async function processPlatform(manifestFile, assetDirectory, platform, outputDirectory, plugins, cacheDirectory) {
    switch (platform) {
        case "n64_libultra": {
            const processN64 = require("./n64_libultra/Process");
            await processN64(manifestFile, assetDirectory, outputDirectory, plugins, cacheDirectory);
            break;
        }

        case "n64_libdragon":
            const processN64Libdragon = require("./n64_libdragon/Process");
            await processN64Libdragon(manifestFile, assetDirectory, outputDirectory, plugins, cacheDirectory);
            break;

        case "desktop":{
            const processDesktop = require("./desktop/Process").processDesktop;
            await processDesktop(manifestFile, assetDirectory, outputDirectory, plugins, cacheDirectory);
            break;
        }

        case "web":{
            // note: right now only support 32 bit wasm is supported.
            const processWeb = require("./web/Process");
            await processWeb(manifestFile, assetDirectory, outputDirectory, plugins, cacheDirectory);
            break;
        }

        default:
            throw new Error(`Unsupported platform: ${platform}`);
    }
}

function loadPlugins(pluginManifestPath) {
    const plugins = new Plugins();

    if (!pluginManifestPath) {
        return plugins;
    }

    pluginManifestPath = path.resolve(pluginManifestPath);

    if (!fse.existsSync(pluginManifestPath)) {
        throw new Error(`Plugin manifest does not exist: ${pluginManifestPath}`);
    }

    plugins.load(pluginManifestPath);

    return plugins;
}

module.exports = {
    prepareAssets: prepareAssets
};