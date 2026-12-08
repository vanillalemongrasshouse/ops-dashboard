<?php
/**
 * Plugin Name: Ops Dashboard Connector
 * Description: ส่งสถานะอัปเดต WordPress ปลั๊กอิน และธีม ให้ Ops Dashboard และรับคำสั่งอัปเดตจากแดชบอร์ด
 * Version: 1.0.0
 * Requires PHP: 7.4
 *
 * ตั้งคีย์ใน wp-config.php:  define( 'OPSDASH_KEY', 'คีย์ยาวๆ อย่างน้อย 32 ตัวอักษร' );
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

function opsdash_authorized( WP_REST_Request $req ) {
	if ( ! defined( 'OPSDASH_KEY' ) || strlen( OPSDASH_KEY ) < 32 ) {
		return new WP_Error( 'opsdash_no_key', 'ยังไม่ได้ตั้ง OPSDASH_KEY ใน wp-config.php (อย่างน้อย 32 ตัวอักษร)', array( 'status' => 403 ) );
	}
	$given = (string) $req->get_header( 'x-opsdash-key' );
	return hash_equals( OPSDASH_KEY, $given ) ? true : new WP_Error( 'opsdash_forbidden', 'คีย์ไม่ถูกต้อง', array( 'status' => 401 ) );
}

function opsdash_load_admin() {
	require_once ABSPATH . 'wp-admin/includes/plugin.php';
	require_once ABSPATH . 'wp-admin/includes/theme.php';
	require_once ABSPATH . 'wp-admin/includes/update.php';
	require_once ABSPATH . 'wp-admin/includes/file.php';
	require_once ABSPATH . 'wp-admin/includes/misc.php';
	require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';
}

function opsdash_status() {
	opsdash_load_admin();
	// เช็กกับ wordpress.org อย่างมากชั่วโมงละครั้ง (แดชบอร์ดเรียกทุก 5 นาที)
	if ( false === get_transient( 'opsdash_checked' ) ) {
		wp_version_check();
		wp_update_plugins();
		wp_update_themes();
		set_transient( 'opsdash_checked', 1, HOUR_IN_SECONDS );
	}

	global $wp_version;
	$core_update = null;
	$updates     = get_core_updates();
	if ( is_array( $updates ) && isset( $updates[0] ) && 'upgrade' === $updates[0]->response ) {
		$core_update = $updates[0]->current;
	}

	$plugin_updates = get_site_transient( 'update_plugins' );
	$plugins        = array();
	foreach ( get_plugins() as $file => $data ) {
		$u         = isset( $plugin_updates->response[ $file ] ) ? $plugin_updates->response[ $file ] : null;
		$plugins[] = array(
			'file'        => $file,
			'slug'        => dirname( $file ) === '.' ? basename( $file, '.php' ) : dirname( $file ),
			'name'        => $data['Name'],
			'version'     => $data['Version'],
			'new_version' => $u ? $u->new_version : null,
			'active'      => is_plugin_active( $file ),
		);
	}

	$theme_updates = get_site_transient( 'update_themes' );
	$themes        = array();
	foreach ( wp_get_themes() as $slug => $theme ) {
		$u        = isset( $theme_updates->response[ $slug ] ) ? $theme_updates->response[ $slug ] : null;
		$themes[] = array(
			'slug'        => $slug,
			'name'        => $theme->get( 'Name' ),
			'version'     => $theme->get( 'Version' ),
			'new_version' => $u ? $u['new_version'] : null,
			'active'      => get_stylesheet() === $slug,
		);
	}

	return array(
		'core'    => array( 'current' => $wp_version, 'update' => $core_update ),
		'plugins' => $plugins,
		'themes'  => $themes,
		'php'     => PHP_VERSION,
	);
}

function opsdash_update( WP_REST_Request $req ) {
	opsdash_load_admin();
	@set_time_limit( 300 );
	$type = sanitize_key( $req->get_param( 'type' ) );
	$slug = sanitize_text_field( (string) $req->get_param( 'slug' ) );
	$skin = new Automatic_Upgrader_Skin();

	if ( ! WP_Filesystem() ) {
		return array( 'ok' => false, 'message' => 'เขียนไฟล์บนเซิร์ฟเวอร์ไม่ได้ ให้อัปเดตผ่าน wp-admin แทน' );
	}

	if ( 'plugin' === $type ) {
		wp_update_plugins();
		if ( ! array_key_exists( $slug, get_plugins() ) ) {
			return array( 'ok' => false, 'message' => 'ไม่พบปลั๊กอินนี้' );
		}
		$was_active = is_plugin_active( $slug );
		$result     = ( new Plugin_Upgrader( $skin ) )->upgrade( $slug );
		if ( $was_active && ! is_plugin_active( $slug ) ) {
			activate_plugin( $slug );
		}
	} elseif ( 'theme' === $type ) {
		wp_update_themes();
		$result = ( new Theme_Upgrader( $skin ) )->upgrade( $slug );
	} elseif ( 'core' === $type ) {
		wp_version_check();
		$updates = get_core_updates();
		if ( empty( $updates ) || 'upgrade' !== $updates[0]->response ) {
			return array( 'ok' => false, 'message' => 'ไม่มีอัปเดต WordPress' );
		}
		$result = ( new Core_Upgrader( $skin ) )->upgrade( $updates[0] );
	} else {
		return array( 'ok' => false, 'message' => 'ประเภทไม่ถูกต้อง' );
	}

	if ( is_wp_error( $result ) ) {
		return array( 'ok' => false, 'message' => $result->get_error_message() );
	}
	if ( false === $result || null === $result ) {
		$errors = $skin->get_errors();
		return array( 'ok' => false, 'message' => $errors->has_errors() ? $errors->get_error_message() : 'อัปเดตไม่สำเร็จ' );
	}
	delete_transient( 'opsdash_checked' );
	return array( 'ok' => true, 'message' => 'อัปเดตเรียบร้อย' );
}

add_action(
	'rest_api_init',
	function () {
		register_rest_route(
			'opsdash/v1',
			'/status',
			array(
				'methods'             => 'GET',
				'callback'            => 'opsdash_status',
				'permission_callback' => 'opsdash_authorized',
			)
		);
		register_rest_route(
			'opsdash/v1',
			'/update',
			array(
				'methods'             => 'POST',
				'callback'            => 'opsdash_update',
				'permission_callback' => 'opsdash_authorized',
			)
		);
	}
);
