'use strict';
/**
 * shim.js - loaded into the Design Center's app processes (NODE_OPTIONS=--require <this file>).
 *
 * The apps open the cluster renderer at the car's path, /dev/shm/cluster-render/render.sock. When DC_CLUSTER_SOCK
 * is set, a connection to that one path goes to the Design Center's stand-in instead. Nothing else changes: every
 * other connection, and the apps' own code, are as on the car.
 */
const net = require('net');

const CAR = '/dev/shm/cluster-render/render.sock';
const TO = process.env.DC_CLUSTER_SOCK;

if (TO) {
    const swap = (orig) => function () {
        const a = Array.prototype.slice.call(arguments);
        if (a[0] === CAR) a[0] = TO;
        else if (a[0] && typeof a[0] === 'object' && a[0].path === CAR) a[0] = Object.assign({}, a[0], { path: TO });
        return orig.apply(this, a);
    };
    net.connect = swap(net.connect);
    net.createConnection = swap(net.createConnection);
}
