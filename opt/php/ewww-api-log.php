<?php

/**
 * Logs HTTP requests to EWWW Image Optimizer's external services.
 *
 * EWWW sends JPEGs to its Compress API when its bundled jpegtran cannot run.
 * This records every request to its hosts, so the pod logs show whether that
 * happens. It only logs: nothing is blocked.
 *
 *   kubectl logs deploy/wordpress -c wordpress | grep ewww-api-log
 */

add_action('http_api_debug', function ($response, $context, $class, $args, $url) {
    $host = strtolower((string) wp_parse_url($url, PHP_URL_HOST));

    $watched = ['exactlywww.net', 'exactlywww.com', 'ewww.io', 'exactdn.com', 'ewwwio-test.sfo2.digitaloceanspaces.com'];
    $match   = false;
    foreach ($watched as $domain) {
        if ($host === $domain || str_ends_with($host, '.' . $domain)) {
            $match = true;
            break;
        }
    }
    if (!$match) {
        return;
    }

    $body     = isset($args['body']) && is_string($args['body']) ? $args['body'] : '';
    $filename = '';
    if ($body !== '' && preg_match('/filename="([^"]*)"/', substr($body, 0, 16384), $m)) {
        $filename = $m[1];
    }

    $status = is_wp_error($response)
        ? 'error:' . $response->get_error_message()
        : (string) wp_remote_retrieve_response_code($response);

    if (defined('WP_CLI') && WP_CLI) {
        $via = 'wp-cli';
    } elseif (wp_doing_cron()) {
        $via = 'cron';
    } elseif (wp_doing_ajax()) {
        $via = 'ajax';
    } elseif (defined('REST_REQUEST') && REST_REQUEST) {
        $via = 'rest';
    } else {
        $via = 'web';
    }

    error_log(sprintf(
        '[ewww-api-log] %s %s://%s%s status=%s bytes=%d file=%s blog=%d site=%s via=%s uri=%s',
        $args['method'] ?? 'GET',
        wp_parse_url($url, PHP_URL_SCHEME),
        $host,
        (string) wp_parse_url($url, PHP_URL_PATH),
        $status,
        strlen($body),
        $filename !== '' ? $filename : '-',
        get_current_blog_id(),
        (string) wp_parse_url(home_url(), PHP_URL_HOST),
        $via,
        strtok($_SERVER['REQUEST_URI'] ?? '', '?') ?: '-'
    ));
}, 10, 5);
