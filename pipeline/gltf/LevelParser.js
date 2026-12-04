const CollisionGeometry = require("./CollisionGeometry");
const Bounding = require("./Bounding");
const GLTFLoader = require("./GLTFLoader");
const GLTFUtil = require("./GLTFUtil");
const MaterialBundle = require("./MaterialBundle");
const N64Node = require("./Node");
const Scene = require("./Scene");

class LevelParser {
    gltfData = null;
    layerMap = null;
    scenes = [];
    collisonMeshMap = new Map();
    transformCustomBoundingBoxIndex = -1;

    /** Index into the gltf node array that represents current scne mesh collider root*/
    _meshColliderNodeIndex = GLTFLoader.InvalidNodeIndex;

    _meshes = [];

    async parse(gltfPath, layerMap) {
        this._reset();

        this.layerMap = layerMap;
        await this.gltfData.loadFile(gltfPath);

        const gltf = this.gltfData.gltf;

        // blender will export with the "scene" property, but GLTF-Transform may not
        // in the case where its not present, assume the first scene in the scenes array.
        const gltfSceneIndex = Object.hasOwn(gltf, "scene") ? gltf.scene : 0;
        const rootNode = gltf.scenes[gltfSceneIndex];

        for (const sceneIndex of rootNode.nodes) {
            const scene = this._parseScene(sceneIndex);

            if (scene) {
                this.scenes.push(scene);
            }
        }
    }

    createCollisionGeometry(cellCountX, cellCountZ) {
        for (const scene of this.scenes) {
            scene.collisionGeometry = CollisionGeometry.createFromScene(scene, this.gltfData, cellCountX, cellCountZ);
        }
    }

    _parseCollisionMeshes(scene, gltfRootNode) {
        const gltfCollidersNodeRoot = GLTFUtil.findChildNodeStartingWith(this.gltfData, gltfRootNode, "Colliders");
        if (!gltfCollidersNodeRoot) {
            return null;
        }

        for (const child_index of gltfCollidersNodeRoot.children) {
            const gltfNode = this.gltfData.gltf.nodes[child_index];

            if (!Object.hasOwn(gltfNode, "mesh")) {
                continue;
            }

            if (this.collisonMeshMap.has(gltfNode.name)) {
                throw new Error(`duplicate collion mesh name: ${gltfNode.name}`)
            }

            this.collisonMeshMap.set(gltfNode.name, scene.collisionMeshes.length);
            scene.collisionMeshes.push(this.gltfData.meshes[gltfNode.mesh]);
        }
    }

    _parseSceneExtras(scene, sceneGltfNode) {
        // TODO: Add more supported Extra fields

        if (!Object.hasOwn(sceneGltfNode, "extras")) {
            return;
        }

        const extras = sceneGltfNode["extras"];

        if (Object.hasOwn(extras, "extraColliders")) {
            const extraColliders = parseInt(extras["extraColliders"]);

            if (isNaN(extraColliders)) {
                throw new Error(`Unable to parse extraColliders value for scene: ${scene.name}`);
            }

            scene.colliderCount += extraColliders;
        }

        if (Object.hasOwn(extras, "extraMeshInstances")) {
            const extraMeshInstances = parseInt(extras["extraMeshInstances"]);

            if (isNaN(extraMeshInstances)) {
                throw new Error(`Unable to parse extraMeshInstances value for scene: ${scene.name}`);
            }

            scene.meshInstanceCount += extraMeshInstances;
        }

        if (Object.hasOwn(extras, "extraSkinnedMeshInstances")) {
            const extraSkinnedMeshInstances = parseInt(extras["extraSkinnedMeshInstances"]);

            if (isNaN(extraSkinnedMeshInstances)) {
                throw new Error(`Unable to parse extraSkinnedMeshInstances value for scene: ${scene.name}`);
            }

            scene.skinnedMeshInstanceCount += extraSkinnedMeshInstances;
        }

        if (Object.hasOwn(extras, "extraMeshes")) {
            const extraMeshes = parseInt(extras["extraMeshes"]);

            if (isNaN(extraMeshes)) {
                throw new Error(`Unable to parse extraMeshes value for scene: ${scene.name}`);
            }

            scene.extraMeshCount += extraMeshes;
        }

        if (Object.hasOwn(extras, "extraNodes")) {
            const extraNodes = parseInt(extras["extraNodes"]);

            if (isNaN(extraNodes)) {
                throw new Error(`Unable to parse extraNodes value for scene: ${scene.name}`);
            }

            scene.extraNodeCount += extraNodes;
        }
    }

    _parseNode(scene, parentNode, gltfNode) {
        const node = LevelParser.createAndAddNode(scene, parentNode, gltfNode);
        node.name = parentNode === null ? "root" : gltfNode.name; 

        const gltf = this.gltfData.gltf;

        this._extractNodeTransform(gltfNode, node);
        this._parseNodeExtras(scene, gltfNode, node);
        this._parseNodeMesh(scene, gltfNode, node);

        // if this node has a specific type we will not recusrively parse it.
        // Dealing with it's hierarchy will be left as an exersice to a downstream class or plugin
        if (Object.hasOwn(gltfNode, "children") && node.nodeType === null) {
            for (const childIndex of gltfNode.children) {
                const gltfChildNode = gltf.nodes[childIndex];
                const nodeHasName = Object.hasOwn(gltfChildNode, "name");

                if (nodeHasName) {
                    // Note that nodes that are prefixed with '_' are special and should be skipped for traversal.
                    // They will be parsed by specific functionality as needed.
                    if (gltfChildNode.name.startsWith("_")) {
                        continue;
                    }
                }

                this._parseNode(scene, node, gltfChildNode);
            }
        }

        // If we got here and no explicit value was set for the collider, we want to make sure to write the NoCollider value so the
        // runtime loader knows nothing is needed
        if (node.collider === N64Node.UnspecifiedCollider) {
            node.collider = N64Node.NoCollider
        }

        if (node.collider != N64Node.NoCollider) {
            scene.colliderCount += 1;
        }
    }

    static createAndAddNode(scene, parentNode, gltfNode) {
        const node = new N64Node(scene.nodes.length, parentNode, gltfNode);
        scene.nodes.push(node);

        if (parentNode) {
            parentNode.childNodes.push(node);
        }

        return node;
    }

    _parseScene(sceneRootNodeIndex) {
        const gltf = this.gltfData.gltf;
        const gltfRootNode = gltf.nodes[sceneRootNodeIndex];

        const scene = new Scene();
        scene.name = Object.hasOwn(gltfRootNode, "name") ? gltfRootNode.name : `scene_${sceneRootNodeIndex}`;
        scene.materialBundle = new MaterialBundle(this.gltfData);

        this._parseSceneExtras(scene, gltfRootNode);
        this._parseCollisionMeshes(scene, gltfRootNode);
        const gltfSceneNodeRoot = GLTFUtil.findChildNodeStartingWith(this.gltfData, gltfRootNode, "Scene");
        if (!gltfSceneNodeRoot) {
            throw new Error(`Invalid Scene structure detected for root node: ${gltfRootNode.name}`);
        }

        this._parseNode(scene, null, gltfSceneNodeRoot);

        LevelParser.assignNodeChildPointers(scene);

        for (const meshIndex of scene.meshBundle) {
            this.gltfData.validateMeshPrimitives(this.gltfData.meshes[meshIndex]);
        }

        return scene;
    }

    /** Parent is assigned via AddOrCreate, however the children pointers need
     *  to be setup before writing.
     */
    static assignNodeChildPointers(scene) {
        for (const node of scene.nodes) {
            if (node.childNodes.length === 0) {
                continue;
            }

            let currentChild = node.childNodes[0];
            node.firstChildNode = currentChild;

            for (let i = 1; i < node.childNodes.length; i++) {
                currentChild.nextSiblingNode = node.childNodes[i];
                currentChild = node.childNodes[i];
            }
        }
    }

    _parseNodeExtras(scene, gltfNode, node) {
        if (!Object.hasOwn(gltfNode, "extras")) {
            return;
        }

        const extras = gltfNode.extras;

        if (Object.hasOwn(extras, "layers")) {
            const layerNames = extras.layers.split(' ');
            let layerMask = 0;

            for (const layerName of layerNames) {
                if (!this.layerMap.has(layerName))
                    throw new Error(`Node ${node.name}: No layer map value found for layer: ${layerName}`);

                layerMask |= this.layerMap.get(layerName);
            }

            node.layerMask = layerMask;
        }

        if (Object.hasOwn(extras, "data")) {
            const dataValue = parseInt(extras.data);
            
            if (isNaN(dataValue)) {
                throw new Error(`${node.name}: Unable to parse int value for data '${extras.data}'`);
            }

            node.data = dataValue;
        }


        if (Object.hasOwn(extras, "mesh")) {
            // Node extras may specify that the mesh attached to the node should be ignored.
            // This is useful for creating stand in geometry in blender that will be replaced
            // by something else at runtime.
            if (extras.mesh === "ignore" || extras.mesh === "none"){
                node.mesh = N64Node.MeshIgnored;
            }
        }

        if (Object.hasOwn(extras, "collider")) {
            const colliderName = extras.collider;

            if (colliderName === "none") {
                node.collider = N64Node.NoCollider;
            }
            else {
                if (!this.collisonMeshMap.has(colliderName)) {
                    throw new Error(`Node ${node.name}: invalid collision mesh name specified: ${colliderName}`);
                }

                const collisionMeshIndex = this.collisonMeshMap.get(colliderName);
                node.collider = N64Node.ColliderType.CollisionMesh | (collisionMeshIndex << 16);
            }
        }

        if (Object.hasOwn(extras, "collisionType")) {
            const collisionType = extras.collisionType.toLowerCase();
            switch(collisionType) {
                case "static":
                    node.collisionType = N64Node.CollisionType.Static;
                    break;
                case "sphere":
                    this._getCustomBoundingSphereForNode(scene, node, gltfNode);
                    node.collisionType = N64Node.CollisionType.Sphere;
                    break;
                case "box":
                    this._getCustomBoundingBoxForNode(scene, node, gltfNode);
                    node.collisionType = N64Node.CollisionType.Box;
                    break;
                case "mesh":
                    node.collisionType = N64Node.CollisionType.Mesh;
                    node.collider = N64Node.ColliderType.Box | (GLTFLoader.BoxColliderUseMeshBounding);
                    break;
                case "none":
                    node.collisionType = N64Node.CollisionType.None;
                    node.collider = N64Node.NoCollider;
                    break;

                default:
                    throw new Error(`Unknown collision type for node '${node.name}: ${collisionType}'`);
            }
        }

        if (Object.hasOwn(extras, "nodeType")) {
            const nodeTypeName = extras.nodeType.toLowerCase();

            if (nodeTypeName !== "default") {
                node.nodeType = nodeTypeName;

                if (scene.nodeTypes.has(node.nodeType)) {
                    scene.nodeTypes.get(node.nodeType).push(node);
                } else {
                    scene.nodeTypes.set(node.nodeType, [node]);
                }
            }
        }
    }

    _reset() {
        this.gltfData = new GLTFLoader();
        this.scenes = [];
        this.layerMap = null;
    }

    _extractNodeTransform(gltfNode, node) {
        if (gltfNode.translation) {
            node.position = gltfNode.translation.slice();
        }

        if (gltfNode.rotation) {
            node.rotation = gltfNode.rotation.slice();
        }

        if (gltfNode.scale) {
            node.scale = gltfNode.scale.slice();
        }

        // Note: node's parent should always be parsed before any child.
        node.computeWorldMatrix();
    }

    /** Precondition: node has its trasnform values set*/
    _getCustomBoundingBoxForNode(scene, node, gltfNode) {
        const gltfBoundingNode = GLTFUtil.findChildNodeStartingWith(this.gltfData, gltfNode, "_boundingBox");

        if (gltfBoundingNode === null) {
            throw new Error(`Node '${node.name} declares collisionType of 'box' but does not have a child named '_boundingBox'`);
        }

        const center = Object.hasOwn(gltfBoundingNode, "translation") ? gltfBoundingNode.translation : [0.0, 0.0, 0.0];
        const extents = Object.hasOwn(gltfBoundingNode, "scale") ? gltfBoundingNode.scale : [1.0, 1.0, 1.0];
        
        const bounding = new Bounding();
        bounding.setFromCenterAndExtents(center, extents);

        const boundingBoxIndex = scene.customBoundingBoxes.length;
        scene.customBoundingBoxes.push(bounding);
        node.collider = N64Node.ColliderType.Box | (boundingBoxIndex << 16)
    }

    /** bounding spheres will use the same storage as boxes just to keep things simpler, result is two extra non used floats */
    _getCustomBoundingSphereForNode(scene, node, gltfNode) {
        const gltfBoundingNode = GLTFUtil.findChildNodeStartingWith(this.gltfData, gltfNode, "_boundingSphere");

        if (gltfBoundingNode === null) {
            throw new Error(`Node '${node.name} declares collisionType of 'box' but does not have a child named '_boundingSphere'`);
        }

        const center = Object.hasOwn(gltfBoundingNode, "translation") ? gltfBoundingNode.translation : [0.0, 0.0, 0.0];
        const scale = Object.hasOwn(gltfBoundingNode, "scale") ? gltfBoundingNode.scale : [1.0, 1.0, 1.0];

        const radius = Math.max(scale[0], scale[1], scale[2]);
        const boundingBoxIndex = scene.customBoundingBoxes.length;
        scene.customBoundingBoxes.push(Bounding.createFromMinMax(center, [radius, radius, radius]));
        node.collider = N64Node.ColliderType.Sphere | (boundingBoxIndex << 16);
    }

    _parseNodeMesh(scene, gltfNode, node) {
        // This was set when parsing node extras
        if (node.mesh == N64Node.MeshIgnored || !Object.hasOwn(gltfNode, "mesh")) {
            node.mesh = N64Node.NoMesh;
            return;
        }

        node.mesh = scene.bundleMeshIndex(gltfNode.mesh);
        scene.meshInstanceCount += 1;
    }
}

module.exports = LevelParser;