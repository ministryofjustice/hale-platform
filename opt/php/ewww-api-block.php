<?php

/**
 * Keeps EWWW Image Optimizer from sending data to its vendor.
 *
 * Without local tools (e.g. jpegtran on arm64), EWWW uploads images to its
 * API. Requests to its domains fail here instead, and the image is left
 * unoptimised. Covers the WordPress HTTP API only, which is what EWWW uses.
 */

// Force off the HelpScout help widget, usage stats, and their opt-in notices.
// EWWW reads these constants in place of the same-named options.
defined('EWWW_IMAGE_OPTIMIZER_ENABLE_HELP') || define('EWWW_IMAGE_OPTIMIZER_ENABLE_HELP', false);
defined('EWWW_IMAGE_OPTIMIZER_ENABLE_HELP_NOTICE') || define('EWWW_IMAGE_OPTIMIZER_ENABLE_HELP_NOTICE', true);
defined('EWWW_IMAGE_OPTIMIZER_ALLOW_TRACKING') || define('EWWW_IMAGE_OPTIMIZER_ALLOW_TRACKING', false);
defined('EWWW_IMAGE_OPTIMIZER_TRACKING_NOTICE') || define('EWWW_IMAGE_OPTIMIZER_TRACKING_NOTICE', true);

add_filter('pre_http_request', function ($response, $parsed_args, $url) {
    $host = strtolower((string) wp_parse_url($url, PHP_URL_HOST));

    // The domains and all their subdomains, with or without a trailing dot.
    if (preg_match('/(?:^|\.)(?:exactlywww\.(?:net|com)|ewww\.io|exactdn\.com)\.?$/', $host)) {
        return new WP_Error('ewww_api_blocked', 'Requests to EWWW Image Optimizer domains are blocked.');
    }

    return $response;
}, 10, 3);
