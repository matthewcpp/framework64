const Bounding = require("../gltf/Bounding");
const N64Node = require("../gltf/Node");

const fs = require("fs");
const Environment = require("../Environment");

/// The order these values are written should correspond with the SceneInfo struct in framework64/scene.h
function writeSceneInfo(scene, file, writer) {
    const sceneInfoBuffer = Buffer.alloc(32);
    let index = 0;

    index = writer.writeUInt16(sceneInfoBuffer, scene.nodes.length, index);
    index = writer.writeUInt16(sceneInfoBuffer, scene.extraNodeCount, index);
    index = writer.writeUInt16(sceneInfoBuffer, scene.meshBundle.length, index);
    index = writer.writeUInt16(sceneInfoBuffer, scene.extraMeshCount, index);
    index = writer.writeUInt32(sceneInfoBuffer, scene.meshInstanceCount, index);
    index = writer.writeUInt32(sceneInfoBuffer, /* skinned mesh count */ 0, index);
    index = writer.writeUInt32(sceneInfoBuffer, scene.skinnedMeshInstanceCount, index);
    index = writer.writeUInt32(sceneInfoBuffer, scene.colliderCount, index);
    index = writer.writeUInt32(sceneInfoBuffer, scene.customBoundingBoxes.length, index);
    index = writer.writeUInt16(sceneInfoBuffer, !!scene.materialBundle ? 1 : 0, index);
    index = writer.writeUInt16(sceneInfoBuffer, !!scene.collisionGeometry ? 1 : 0, index);

    fs.writeSync(file, sceneInfoBuffer);
}

function writeNodes(environment, scene, writer, file) {
    const is64Bit = environment.architecture === Environment.Architecture.Arch64;
    const sizeOfVoidPtr = is64Bit ? 8 : 4;
    const transformBuffer = Buffer.allocUnsafe(40 + (3 * sizeOfVoidPtr));
    const propertiesBuffer = Buffer.allocUnsafe(4 * sizeOfVoidPtr);
    // matrix buffer is currently left empty as it is calculated at runtime
    // this could probably be calulated here and written to file
    const n64MatrixBuffer = Buffer.alloc(64, 0);

    for (const node of scene.nodes) {
        let index = 0;

        // write the transform data. The order that this data is written needs to match up with
        // fw64Transfrom in transform.h
        for (const val of node.position)
            index = writer.writeFloat(transformBuffer, val, index);

        for (const val of node.rotation)
            index = writer.writeFloat(transformBuffer, val, index);

        for (const val of node.scale)
            index = writer.writeFloat(transformBuffer, val, index);

        // write node hierarchy data
        const parentNodeIndex = node.parentNode !== null ? node.parentNode.index : N64Node.InvalidNodeIndex;
        const firstChildNodeIndex = node.firstChildNode !== null ? node.firstChildNode.index :  N64Node.InvalidNodeIndex;
        const nextSiblingNodeIndex = node.nextSiblingNode !== null ? node.nextSiblingNode.index : N64Node.InvalidNodeIndex;
        
        // TODO: add function to write pointer sized int?
        if (is64Bit) {
            index = writer.writeUInt64(transformBuffer, parentNodeIndex, index);
            index = writer.writeUInt64(transformBuffer, firstChildNodeIndex, index);
            index = writer.writeUInt64(transformBuffer, nextSiblingNodeIndex, index);
        } else {
            index = writer.writeUInt32(transformBuffer, parentNodeIndex, index);
            index = writer.writeUInt32(transformBuffer, firstChildNodeIndex, index);
            index = writer.writeUInt32(transformBuffer, nextSiblingNodeIndex, index);
        }

        index = 0

        // write properties data
        // this needs to line up with node.h
        if (is64Bit) {
            index = writer.writeUInt64(propertiesBuffer, node.collider, index);
            index = writer.writeUInt64(propertiesBuffer, node.mesh, index);
            index = writer.writeUInt64(propertiesBuffer, node.data, index);
            index = writer.writeUInt32(propertiesBuffer, node.layerMask, index);
            index = writer.writeUInt32(propertiesBuffer, 0, index); // this is for alignment purposes
        } else {
            index = writer.writeUInt32(propertiesBuffer, node.collider, index);
            index = writer.writeUInt32(propertiesBuffer, node.mesh, index);
            index = writer.writeUInt32(propertiesBuffer, node.data, index);
            index = writer.writeUInt32(propertiesBuffer, node.layerMask, index);
        }

        fs.writeSync(file, transformBuffer);
        fs.writeSync(file, n64MatrixBuffer);
        fs.writeSync(file, propertiesBuffer);
    }
}

function writeCustomBoundingBoxes(scene, writer, file) {
    const boundingBuffer = Buffer.allocUnsafe(Bounding.SizeOf);

    for (const customBoundingBox of scene.customBoundingBoxes) {
        customBoundingBox.write(writer, boundingBuffer, 0);
        fs.writeSync(file, boundingBuffer);
    }
}

module.exports = {
    writeSceneInfo: writeSceneInfo,
    writeNodes: writeNodes,
    writeCustomBoundingBoxes: writeCustomBoundingBoxes
};
