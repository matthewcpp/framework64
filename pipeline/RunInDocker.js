const { spawn } = require("child_process");
const fse = require("fs-extra");
const path = require("path");

/* Determines if the current pipeline needs to run in docker, and if it does, launches the container and runs the pipeline.
   Note that the return value of the function does not indicate success of the pipeline, only if a container was launched.
   If the pipeline fails inside the container, the returned promise is rejected.
*/
async function runInDocker(manifestFile, assetDirectory, platform, outputDirectory, pluginManifest, cacheDirectory = null) {
    const currentlyRunningInDocker = Object.hasOwn(process.env, "FW64_DOCKER_CONTAINER");

    // We are currently running in the correct container, nothing to do here, continue on with the asset pipeline processing
    if (currentlyRunningInDocker && platform === process.env.FW64_DOCKER_CONTAINER) {
        return false;
    }

    if (currentlyRunningInDocker && platform !== process.env.FW64_DOCKER_CONTAINER) {
        throw new Error(`Attempting to build pipeline for ${platform} while running in ${process.env.FW64_DOCKER_CONTAINER} container.`)
    }

    // at this point we need to launch the correct container
    switch (platform) {
        case "desktop":
        case "web":
            return false;

        case "n64_libultra":
        case "n64_libdragon":
            await runPipelineInContainer(manifestFile, assetDirectory, platform, outputDirectory, pluginManifest, cacheDirectory);
            return true;

        default:
            throw new Error(`Error launching docker container for platform: ${platform}`);
    }
}

function dockerRunArgsFromEnvironment(environment, containerName, scriptPath) {
    return dockerRunArgs(environment.manifestFile, environment.assetDirectory, environment.platform,
                         environment.outputDirectory, /* TODO: fix this */ "pluginManifestFile", containerName, scriptPath, environment.cacheDirectory);
}

/** Returns the arguments for the docker command that runs the pipeline for the supplied platform in its container */
function dockerRunArgs(assetManifestFile, assetDirectory, platform, outputDirectory, pluginManifestFile, containerName, scriptPath, cacheDirectory = null) {
    const pipelineDir = path.dirname(__filename);

    // docker requires absolute paths for bind mounts
    assetManifestFile = path.resolve(assetManifestFile);
    const assetManifestDir = path.dirname(assetManifestFile);

    // note we specifically use posix here to get the '/' separator so that path will be correct if performing build on windows.
    const containerAssetManifestFile = path.posix.join("/manifest_dir", path.basename(assetManifestFile));

    const bindMounts = [
        "-v", `${pipelineDir}:/opt/framework64/pipeline`,
        "-v", `${assetManifestDir}:/manifest_dir`,
        "-v", `${path.resolve(assetDirectory)}:/asset_dir`,
        "-v", `${path.resolve(outputDirectory)}:/output_dir`,
    ];

    const pipelineArgs = [];

    // the cache directory is optional, without it the pipeline uses a temporary directory inside the container
    if (cacheDirectory) {
        bindMounts.push("-v", `${path.resolve(cacheDirectory)}:/cache_dir`);
        pipelineArgs.push("--cache-dir", "/cache_dir");
    }

    pipelineArgs.push(
        platform,
        containerAssetManifestFile,
        "/asset_dir",
        "/output_dir"
    );

    if (pluginManifestFile) {
        pluginManifestFile = path.resolve(pluginManifestFile);
        const pluginDir = path.dirname(pluginManifestFile);
        const containerPluginManifestFile = path.posix.join("/plugin_dir", path.basename(pluginManifestFile));

        bindMounts.push("-v", `${pluginDir}:/plugin_dir`);
        pipelineArgs.push(containerPluginManifestFile);
    }

    return [
        "run", "--rm",
        "--platform", "linux/amd64",
        ...bindMounts,
        containerName,
        "node", scriptPath,
        ...pipelineArgs
    ];
}

async function runPipelineInContainer(assetManifestFile, assetDirectory, platform, outputDirectory, pluginManifestFile, cacheDirectory) {
    const containerName = `matthewcpp/framework64_${platform}`;
    const pipelineScript = "/opt/framework64/pipeline/RunPipeline.js";
    const args = dockerRunArgs(assetManifestFile, assetDirectory, platform, outputDirectory, pluginManifestFile, containerName, pipelineScript, cacheDirectory);
    console.log(`Performing pipeline build in container: ${args[args.indexOf("node") - 1]}`);

    // create the mounted directories on the host, otherwise docker creates them when mounting, owned by root on linux hosts
    fse.ensureDirSync(outputDirectory);

    if (cacheDirectory) {
        fse.ensureDirSync(cacheDirectory);
    }

    // the container output is streamed directly to the console
    await new Promise((resolve, reject) => {
        const docker = spawn("docker", args, {stdio: "inherit"});

        docker.on("error", error => reject(new Error(`Unable to run docker, which is required to build assets for ${platform}: ${error.message}`)));
        docker.on("close", code => {
            if (code === 0) {
                resolve();
            }
            else {
                reject(new Error(`Asset pipeline for ${platform} failed in container (docker exited with status ${code})`));
            }
        });
    });
}

module.exports = runInDocker;
module.exports.dockerRunArgs = dockerRunArgs;
module.exports.dockerRunArgsFromEnvironment = dockerRunArgsFromEnvironment;