// draw.js: draw one fire perimeter polygon (adapted from the HW6 draw tool).
// Click to add vertices, double-click to finish, Escape to cancel. The finished polygon is
// handed to App.onPerimeter (assessment.js), which starts the assessment automatically.
/* global ol, $, App */
(function () {
  'use strict';

  // The AOI layer: red outline, light red fill so the map below stays readable
  var aoiSource = new ol.source.Vector();
  var aoiLayer = new ol.layer.Vector({
    source: aoiSource,
    style: new ol.style.Style({
      fill: new ol.style.Fill({ color: 'rgba(214, 40, 40, 0.10)' }),
      stroke: new ol.style.Stroke({ color: '#c62828', width: 2.5 })
    }),
    visible: false
  });
  aoiLayer.setZIndex(90);
  App.map.addLayer(aoiLayer);

  var sketchStyle = [
    new ol.style.Style({
      fill: new ol.style.Fill({ color: 'rgba(214, 40, 40, 0.08)' }),
      stroke: new ol.style.Stroke({ color: '#c62828', width: 2, lineDash: [6, 4] })
    }),
    new ol.style.Style({
      image: new ol.style.Circle({ radius: 4, fill: new ol.style.Fill({ color: '#fff' }),
        stroke: new ol.style.Stroke({ color: '#c62828', width: 2 }) })
    })
  ];

  var drawInteraction = null;

  function stop() {
    if (drawInteraction) App.map.removeInteraction(drawInteraction);
    drawInteraction = null;
    $('#btn-draw, #btn-draw-again').removeClass('active');
    $('.draw-hint').prop('hidden', true);
  }

  function start() {
    stop();
    App.closePopup();
    drawInteraction = new ol.interaction.Draw({ type: 'Polygon', style: sketchStyle });
    drawInteraction.on('drawend', function (event) {
      var feature = event.feature;
      // let the double-click finish before the interaction is removed
      setTimeout(function () {
        stop();
        aoiSource.clear();
        aoiSource.addFeature(feature);
        if (App.onPerimeter) App.onPerimeter(feature);
      }, 0);
    });
    App.map.addInteraction(drawInteraction);
    $('#btn-draw, #btn-draw-again').addClass('active');
    $('.draw-hint').prop('hidden', false);
  }

  function cancel() {
    if (!drawInteraction) return false;
    drawInteraction.abortDrawing();
    stop();
    return true;
  }

  // Escape cancels drawing (one listener for the whole page)
  $(document).on('keydown.draw', function (evt) {
    if (evt.key === 'Escape') cancel();
  });

  App.draw = {
    start: start,
    cancel: cancel,
    isDrawing: function () { return !!drawInteraction; },
    clear: function () { cancel(); aoiSource.clear(); },
    setVisible: function (on) { aoiLayer.setVisible(on); },
    source: aoiSource,
    layer: aoiLayer
  };
})();
