"use strict";

const assert = require( "assert" );
const path = require( "path" );
const { describe, test, before, afterEach } = require( "node:test" );
const jsdom = require( "jsdom" );
const requirejs = require( "requirejs" );

const ROOT = path.resolve( __dirname, "../.." );
const PROTO_JSON = "{\"__proto__\":{\"devMode\":true}}";

function createWindow() {
	return jsdom.jsdom( "<div id=\"qunit-fixture\"></div>" ).defaultView;
}

function loadDist( filename ) {
	const factory = require( path.join( ROOT, "dist", filename ) );
	return factory( createWindow() );
}

function loadSource() {
	const window = createWindow();
	global.window = window;
	global.document = window.document;

	const context = requirejs.config( {
		context: "src",
		baseUrl: path.join( ROOT, "src" ),
		nodeRequire: require
	} );
	return new Promise( function( resolve, reject ) {
		context( [ "jquery" ], resolve, reject );
	} );
}

function assertPrototypeClean( message ) {
	assert.strictEqual( "devMode" in {}, false, message );
}

afterEach( function() {
	delete Object.prototype.devMode;
} );

function extendTests( getJQuery ) {
	test( "deep extend skips a JSON __proto__ key", function() {
		const jQuery = getJQuery();
		const merged = jQuery.extend( true, {}, JSON.parse(
			"{\"label\":\"member\",\"nested\":{\"a\":" + PROTO_JSON + "}," +
			"\"list\":[" + PROTO_JSON + "],\"__proto__\":{\"devMode\":true}}"
		) );

		assertPrototypeClean( "Object.prototype not polluted" );
		assert.strictEqual( merged.label, "member" );
		assert.strictEqual( merged.devMode, undefined );
		assert.strictEqual( Object.getPrototypeOf( merged ), Object.prototype );
	} );

	test( "shallow extend does not replace the target's prototype", function() {
		const jQuery = getJQuery();
		const merged = jQuery.extend( {}, JSON.parse( PROTO_JSON ) );

		assert.strictEqual( merged.devMode, undefined );
		assert.strictEqual( Object.getPrototypeOf( merged ), Object.prototype );
	} );
}

function ajaxTests( getJQuery ) {
	test( "jQuery.ajax settings do not pollute Object.prototype", function() {
		const jQuery = getJQuery();
		let seen;
		const settings = JSON.parse(
			"{\"url\":\"/x\",\"__proto__\":{\"devMode\":true},\"data\":" + PROTO_JSON + "}"
		);
		settings.global = false;
		settings.beforeSend = function( jqXHR, s ) {
			seen = s;
			return false;
		};

		jQuery.ajax( settings );

		assertPrototypeClean( "Object.prototype not polluted" );
		assert.strictEqual( seen.devMode, undefined );
		assert.strictEqual( seen.data.devMode, undefined );
	} );
}

function effectsTests( getJQuery ) {
	test( "animation options do not pollute Object.prototype", function() {
		const jQuery = getJQuery();
		const elem = jQuery( "#qunit-fixture" );

		elem.animate( { opacity: 0 }, JSON.parse(
			"{\"duration\":0,\"queue\":false,\"extra\":" + PROTO_JSON + "}"
		) );
		jQuery.Animation( elem[ 0 ], { opacity: 1 }, JSON.parse(
			"{\"duration\":0,\"__proto__\":{\"devMode\":true}}"
		) );
		jQuery.fx.stop();

		assertPrototypeClean( "Object.prototype not polluted" );
	} );
}

describe( "src", function() {
	let jQuery;
	const getJQuery = function() {
		return jQuery;
	};

	before( function() {
		return loadSource().then( function( loaded ) {
			jQuery = loaded;
		} );
	} );

	extendTests( getJQuery );
	ajaxTests( getJQuery );
	effectsTests( getJQuery );
} );

[ "jquery.js", "jquery.min.js", "jquery.slim.js", "jquery.slim.min.js" ].forEach( function( file ) {
	describe( "dist/" + file, function() {
		const jQuery = loadDist( file );
		const getJQuery = function() {
			return jQuery;
		};

		extendTests( getJQuery );
		if ( jQuery.ajax ) {
			ajaxTests( getJQuery );
			effectsTests( getJQuery );
		}
	} );
} );
