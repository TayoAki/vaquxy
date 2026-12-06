/**
 * Customer address book (sections/main-addresses.liquid).
 * - Fills each province menu from the data-provinces attribute of the selected country option.
 * - Asks for confirmation before a form marked with data-confirm (address deletion) is submitted.
 */
(function () {
  'use strict';

  function readProvinces(countrySelect) {
    var option = countrySelect.options[countrySelect.selectedIndex];
    if (!option) return [];
    try {
      var list = JSON.parse(option.getAttribute('data-provinces') || '[]');
      return Array.isArray(list) ? list : [];
    } catch (error) {
      return [];
    }
  }

  function fillProvinces(countrySelect, preferred) {
    var scope = countrySelect.form || document;
    var provinceSelect = scope.querySelector('[data-address-province]');
    if (!provinceSelect) return;

    var wrapper = scope.querySelector('[data-address-province-wrap]');
    var provinces = readProvinces(countrySelect);

    provinceSelect.textContent = '';
    provinces.forEach(function (province) {
      var option = document.createElement('option');
      option.value = province[0];
      option.textContent = province[1];
      if (province[0] === preferred) option.selected = true;
      provinceSelect.appendChild(option);
    });

    provinceSelect.disabled = provinces.length === 0;
    if (wrapper) wrapper.hidden = provinces.length === 0;
  }

  function selectValue(select, value) {
    if (!value) return;
    for (var i = 0; i < select.options.length; i += 1) {
      if (select.options[i].value === value) {
        select.selectedIndex = i;
        return;
      }
    }
  }

  function init() {
    var countries = document.querySelectorAll('[data-address-country]');
    Array.prototype.forEach.call(countries, function (countrySelect) {
      var scope = countrySelect.form || document;
      var provinceSelect = scope.querySelector('[data-address-province]');

      selectValue(countrySelect, countrySelect.getAttribute('data-default'));
      fillProvinces(countrySelect, provinceSelect ? provinceSelect.getAttribute('data-default') : '');

      countrySelect.addEventListener('change', function () {
        fillProvinces(countrySelect, '');
      });
    });

    document.addEventListener('submit', function (event) {
      var form = event.target;
      if (!form || !form.hasAttribute || !form.hasAttribute('data-confirm')) return;
      if (!window.confirm(form.getAttribute('data-confirm'))) event.preventDefault();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
