// Verifies how the pipeline decides to run in a container, and the docker command used to do so.
// These tests do not run docker.

const runInDocker = require("../RunInDocker");

const { test } = require("node:test");
const assert = require("node:assert");
const path = require("path");

const pipelineDir = path.resolve(__dirname, "..");

function mountsOf(args) {
    const mounts = {};
    args.forEach((arg, index) => {
        if (arg === "-v") {
            const separator = args[index + 1].lastIndexOf(":");
            mounts[args[index + 1].substring(separator + 1)] = args[index + 1].substring(0, separator);
        }
    });
    return mounts;
}

async function withContainerEnvironment(value, func) {
    const previous = process.env.FW64_DOCKER_CONTAINER;
    if (value === undefined) {
        delete process.env.FW64_DOCKER_CONTAINER;
    }
    else {
        process.env.FW64_DOCKER_CONTAINER = value;
    }

    try {
        return await func();
    }
    finally {
        if (previous === undefined) {
            delete process.env.FW64_DOCKER_CONTAINER;
        }
        else {
            process.env.FW64_DOCKER_CONTAINER = previous;
        }
    }
}

test("docker arguments mount the manifest, asset, output and pipeline directories", () => {
    const args = runInDocker.dockerRunArgs("/game/examples/demo/assets.json", "/game/assets", "n64_libultra", "/game/build/assets", null);

    assert.deepStrictEqual(mountsOf(args), {
        "/opt/framework64/pipeline": pipelineDir,
        "/manifest_dir": "/game/examples/demo",
        "/asset_dir": "/game/assets",
        "/output_dir": "/game/build/assets"
    });

    const image = args.indexOf("matthewcpp/framework64_n64_libultra");
    assert.ok(image > 0);
    assert.deepStrictEqual(args.slice(image + 1), ["node", "/opt/framework64/pipeline/RunPipeline.js", "n64_libultra", "/manifest_dir/assets.json", "/asset_dir", "/output_dir"]);
    assert.deepStrictEqual(args.slice(0, 4), ["run", "--rm", "--platform", "linux/amd64"]);
});

test("docker arguments mount the plugin manifest directory", () => {
    const args = runInDocker.dockerRunArgs("/game/examples/demo/assets.json", "/game/assets", "n64_libultra", "/game/build/assets", "/game/examples/demo/pipeline/plugins.json");

    assert.strictEqual(mountsOf(args)["/plugin_dir"], "/game/examples/demo/pipeline");
    assert.strictEqual(args[args.length - 1], "/plugin_dir/plugins.json");
});

test("relative paths are made absolute for docker", () => {
    const args = runInDocker.dockerRunArgs("assets.json", "assets", "n64_libultra", "out", "plugins/plugins.json");
    const mounts = mountsOf(args);

    assert.strictEqual(mounts["/manifest_dir"], process.cwd());
    assert.strictEqual(mounts["/asset_dir"], path.resolve("assets"));
    assert.strictEqual(mounts["/output_dir"], path.resolve("out"));
    assert.strictEqual(mounts["/plugin_dir"], path.resolve("plugins"));
});

test("desktop and web pipelines run on the host", async () => {
    await withContainerEnvironment(undefined, async () => {
        assert.strictEqual(await runInDocker("assets.json", "assets", "desktop", "out", null), false);
        assert.strictEqual(await runInDocker("assets.json", "assets", "web", "out", null), false);
    });
});

test("pipeline runs directly when already in the platform's container", async () => {
    await withContainerEnvironment("n64_libultra", async () => {
        assert.strictEqual(await runInDocker("assets.json", "assets", "n64_libultra", "out", null), false);
    });
});

test("building a different platform inside a container is an error", async () => {
    await withContainerEnvironment("n64_libultra", async () => {
        await assert.rejects(runInDocker("assets.json", "assets", "n64_libdragon", "out", null));
    });
});

test("unknown platforms are an error", async () => {
    await withContainerEnvironment(undefined, async () => {
        await assert.rejects(runInDocker("assets.json", "assets", "unknown", "out", null));
    });
});
