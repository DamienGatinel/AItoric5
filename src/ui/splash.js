
(function() {
  var splash = document.getElementById('splashScreen');
  if (!splash) return;
  // After 3s, start elegant dissipation animation (0.8s)
  setTimeout(function() {
    splash.style.animation = 'splDissipate 0.8s ease-in forwards';
    setTimeout(function() {
      splash.style.display = 'none';
    }, 850);
  }, 3000);
})();
