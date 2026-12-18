// main.js: tabs, collapsible sidebar, map clicks and map size.
// Loaded last; every listener is attached exactly once here, so switching tabs never
// adds duplicate handlers.
/* global $, App */
(function () {
  'use strict';

  // ---------------------------------------------------------------- tabs
  // One shared map: the view (extent and zoom) is untouched when the tab changes.
  var currentTab = null;
  function setTab(tab) {
    if (tab === currentTab) return;
    currentTab = tab;
    $('.tab').each(function () {
      var on = $(this).data('tab') === tab;
      $(this).toggleClass('active', on).attr('aria-selected', String(on));
    });
    $('#panel-history').prop('hidden', tab !== 'history');
    $('#panel-assessment').prop('hidden', tab !== 'assessment');
    $('body').toggleClass('tab-history', tab === 'history').toggleClass('tab-assessment', tab === 'assessment');
    App.closePopup();
    App.history.setActive(tab === 'history');
    App.assessment.setActive(tab === 'assessment');
    App.setLayerTab(tab);
  }
  $('.tab').on('click', function () { setTab($(this).data('tab')); });
  App.setTab = setTab;

  // ---------------------------------------------------------------- sidebar
  $('#sidebar-toggle').on('click', function () {
    var closed = $('body').toggleClass('sidebar-closed').hasClass('sidebar-closed');
    $(this).attr('aria-expanded', String(!closed));
  });
  if (window.matchMedia('(max-width: 640px)').matches) {
    $('body').addClass('sidebar-closed');
    $('#sidebar-toggle').attr('aria-expanded', 'false');
  }
  // the map follows any change of its container (sidebar open/close, window size)
  if (window.ResizeObserver) {
    new ResizeObserver(function () { App.map.updateSize(); }).observe(document.getElementById('map'));
  } else {
    $(window).on('resize', function () { App.map.updateSize(); });
  }

  // ---------------------------------------------------------------- map clicks
  App.map.on('singleclick', function (evt) {
    if (App.draw.isDrawing()) return;         // clicks add vertices while drawing
    App.identify(evt);
  });
  App.map.on('pointermove', function (evt) {
    if (evt.dragging || App.draw.isDrawing()) { App.map.getTargetElement().style.cursor = ''; return; }
    var hit = App.map.hasFeatureAtPixel(evt.pixel, {
      layerFilter: function (layer) { return !!App.describers[layer.get('kind')]; }, hitTolerance: 4
    });
    App.map.getTargetElement().style.cursor = hit ? 'pointer' : '';
  });

  setTab('history');
})();
