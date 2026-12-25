"use strict";

// Run with `node --test` from the repository root. Needs a Chrome binary (`google-chrome`, or set CHROME_BIN).

const { test } = require( "node:test" );
const assert = require( "node:assert/strict" );
const http = require( "node:http" );
const fs = require( "node:fs" );
const path = require( "node:path" );
const os = require( "node:os" );
const { spawn } = require( "node:child_process" );

const DIST = path.join( __dirname, "..", "..", "dist" );
const BUILDS = [ "jquery.js", "jquery.min.js", "jquery.slim.js", "jquery.slim.min.js" ];

// A browser parses the image below as text of the outer raw-text element,
// so its error handler must never run once jQuery inserts the same string.
function rawTextMarkup( tag, id ) {
	return "<" + tag + "><" + tag + "/><img src='x' title='" + id +
		"' onerror='window.ranHandlers.push(this.title)'>";
}

function pageScript( hasAjax ) {
	return `(async () => {
		window.ranHandlers = [];
		const markup = ${ rawTextMarkup.toString() };
		const settle = () => new Promise( resolve => setTimeout( resolve, 200 ) );

		async function insert( name, fn ) {
			const host = document.createElement( "div" );
			const child = document.createElement( "span" );
			host.appendChild( child );
			document.body.appendChild( host );
			try {
				await fn( host, child, name );
			} catch ( error ) {
				return { name, error: String( error ) };
			}
			await settle();
			return { name, ran: window.ranHandlers.includes( name ) };
		}

		const style = id => markup( "style", id );
		const textarea = id => markup( "textarea", id );
		const cases = {
			"innerHTML (style)": ( host, child, id ) => { host.innerHTML = style( id ); },
			"innerHTML (textarea)": ( host, child, id ) => { host.innerHTML = textarea( id ); },
			"innerHTML (nested style)": ( host, child, id ) => {
				host.innerHTML = "<div>" + style( id ) + "</div>";
			},
			"jQuery()": ( host, child, id ) => jQuery( host ).append( jQuery( style( id ) ) ),
			".html()": ( host, child, id ) => jQuery( host ).html( style( id ) ),
			".html() textarea": ( host, child, id ) => jQuery( host ).html( textarea( id ) ),
			".append()": ( host, child, id ) => jQuery( host ).append( style( id ) ),
			".prepend()": ( host, child, id ) => jQuery( host ).prepend( style( id ) ),
			".before()": ( host, child, id ) => jQuery( child ).before( style( id ) ),
			".after()": ( host, child, id ) => jQuery( child ).after( style( id ) ),
			".replaceWith()": ( host, child, id ) => jQuery( child ).replaceWith( style( id ) ),
			".wrap()": ( host, child, id ) => {
				jQuery( child ).wrap( "<div>" + style( id ) + "</div>" );
			}
		};
		if ( ${ hasAjax } ) {
			cases[ ".load()" ] = ( host, child, id ) => new Promise( resolve => {
				jQuery( host ).load( "/fragment?id=" + encodeURIComponent( id ), resolve );
			} );
			cases[ ".load() with selector" ] = ( host, child, id ) => new Promise( resolve => {
				jQuery( host ).load( "/fragment?id=" + encodeURIComponent( id ) + " img", resolve );
			} );
		}

		const results = [];
		for ( const name of Object.keys( cases ) ) {
			results.push( await insert( name, cases[ name ] ) );
		}
		return results;
	})()`;
}

function startServer() {
	const server = http.createServer( ( req, res ) => {
		const url = new URL( req.url, "http://127.0.0.1" );
		const build = url.pathname.slice( 1 );
		if ( url.pathname === "/fragment" ) {
			res.writeHead( 200, { "Content-Type": "text/html; charset=utf-8" } );
			res.end( rawTextMarkup( "style", url.searchParams.get( "id" ).replace( /[^\w .()]/g, "" ) ) );
		} else if ( BUILDS.includes( build ) ) {
			res.writeHead( 200, { "Content-Type": "text/javascript; charset=utf-8" } );
			res.end( fs.readFileSync( path.join( DIST, build ) ) );
		} else if ( url.pathname === "/page.html" ) {
			res.writeHead( 200, { "Content-Type": "text/html; charset=utf-8" } );
			res.end( "<!DOCTYPE html><script src=\"/" + url.searchParams.get( "build" ) +
				"\"></script>" );
		} else {
			res.writeHead( 404 );
			res.end();
		}
	} );
	return new Promise( resolve => server.listen( 0, "127.0.0.1", () => resolve( server ) ) );
}

async function startChrome( profile ) {
	const port = 9400 + Math.floor( Math.random() * 400 );
	const chrome = spawn( process.env.CHROME_BIN || "google-chrome", [
		"--headless=new",
		"--no-sandbox",
		"--disable-gpu",
		"--disable-dev-shm-usage",
		"--no-first-run",
		"--remote-debugging-port=" + port,
		"--user-data-dir=" + profile,
		"about:blank"
	], { stdio: "ignore" } );
	const exited = new Promise( resolve => chrome.once( "exit", resolve ) );
	for ( let i = 0; i < 50; i++ ) {
		try {
			if ( ( await fetch( "http://127.0.0.1:" + port + "/json/version" ) ).ok ) {
				return { port, stop: () => chrome.kill( "SIGKILL" ) && exited };
			}
		} catch ( _error ) {}
		await new Promise( resolve => setTimeout( resolve, 100 ) );
	}
	chrome.kill( "SIGKILL" );
	throw new Error( "Chrome did not start" );
}

async function evaluateInPage( cdpPort, url, expression ) {
	const created = await fetch(
		"http://127.0.0.1:" + cdpPort + "/json/new?" + encodeURIComponent( url ),
		{ method: "PUT" }
	);
	const target = await created.json();
	const ws = new WebSocket( target.webSocketDebuggerUrl );
	await new Promise( ( resolve, reject ) => {
		ws.addEventListener( "open", resolve );
		ws.addEventListener( "error", reject );
	} );
	let nextId = 0;
	const send = ( method, params ) => new Promise( ( resolve, reject ) => {
		const id = ++nextId;
		ws.addEventListener( "message", function onMessage( event ) {
			const message = JSON.parse( event.data );
			if ( message.id === id ) {
				ws.removeEventListener( "message", onMessage );
				if ( message.error ) {
					reject( new Error( message.error.message ) );
				} else {
					resolve( message.result );
				}
			}
		} );
		ws.send( JSON.stringify( { id, method, params } ) );
	} );

	try {
		for ( let i = 0; i < 50; i++ ) {
			const probe = await send( "Runtime.evaluate",
				{ expression: "typeof jQuery", returnByValue: true } );
			if ( probe.result.value === "function" ) {
				const evaluated = await send( "Runtime.evaluate",
					{ expression, awaitPromise: true, returnByValue: true } );
				if ( evaluated.exceptionDetails ) {
					throw new Error( evaluated.exceptionDetails.text );
				}
				return evaluated.result.value;
			}
			await new Promise( resolve => setTimeout( resolve, 100 ) );
		}
		throw new Error( "jQuery did not load in " + url );
	} finally {
		ws.close();
	}
}

test( "HTML insertion parses markup the same way the browser does", async t => {
	const server = await startServer();
	const origin = "http://127.0.0.1:" + server.address().port;
	const profile = fs.mkdtempSync( path.join( os.tmpdir(), "jquery-manipulation-" ) );
	let chrome;
	try {
		chrome = await startChrome( profile );
		for ( const build of BUILDS ) {
			const results = await evaluateInPage(
				chrome.port,
				origin + "/page.html?build=" + build,
				pageScript( !build.includes( "slim" ) )
			);
			for ( const result of results ) {
				await t.test( build + " " + result.name + " keeps raw-text content inert", () => {
					assert.equal( result.error, undefined );
					assert.equal( result.ran, false, "image error handler ran" );
				} );
			}
		}
	} finally {
		if ( chrome ) {
			await chrome.stop();
		}
		server.close();
		fs.rmSync( profile, { recursive: true, force: true } );
	}
} );
