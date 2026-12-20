const express = require('express');
const { ExpressPeerServer } = require('peer');
const app = express();
const server = app.listen(9000, '127.0.0.1', () => console.log('PeerServer local em 127.0.0.1:9000'));
app.use('/', ExpressPeerServer(server, { path: '/' }));
